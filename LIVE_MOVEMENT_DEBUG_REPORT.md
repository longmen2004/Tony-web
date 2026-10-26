# LIVE_MOVEMENT_DEBUG_REPORT

วันที่: 2026-10-26
ปัญหา: กดค้าง W/A/S/D บนเว็บแล้วหุ่นเดินสะดุดหรือหยุดเป็นช่วงๆ แต่ถ้าใช้จอยจริง (ไม่ผ่านเว็บ) หุ่นเดินต่อเนื่อง

## สถานะ: **ยังไม่ได้แก้ และยังไม่ได้ยืนยันกับหุ่นจริง**

รอบนี้ทำงานจาก session บนคลาวด์ ไม่มีการเชื่อมต่อกับ Pi หรือเว็บที่รันอยู่จริง

- **ยังไม่ได้เรียก Pi API จริง** และยังไม่ได้ดู instance ที่กำลังรันอยู่
- **ยังไม่ได้อ่าน `CLAUDE_LIVE_MOVEMENT_INVESTIGATION.md`** เพราะไฟล์นี้อยู่ใน `pi_pc_movement` ไม่ได้อยู่ใน repo นี้
- **ไม่มีโค้ดฝั่ง Pi** (`pc_movement.py`)
- ผลเทสต์ทั้งหมดในรายงานนี้มาจาก mock จึงใช้ยืนยันว่าแก้หายแล้ว **ไม่ได้**

## สิ่งที่ตรวจแล้ว (อ่านโค้ด)

ไล่เส้นทางของคำสั่งทั้งหมดดังนี้:

```
keydown -> held-movement.mjs -> POST /manual-movement -> manualMovementService -> commandService -> robotApi -> Pi :9030
```

| จุดที่ตรวจ | ผล |
| --- | --- |
| การกดค้าง 1 ครั้ง | ใช้ token เดียว ส่ง `StartPCMovement` ครั้งเดียว ส่ง renew ทุก 400 ms และส่ง stop ครั้งเดียวตอนปล่อย ระหว่างกดค้างไม่มีการ stop/start ซ้ำ ถูกต้อง |
| Renew ติด lock ของ gateway หรือไม่ | ไม่ติด เพราะ `RenewPCMovement` อยู่ใน priority/keepalive จึงข้าม lock และไม่ต้องเช็ก hardware ก่อนส่ง |
| Renew ค้างใน browser | browser ตัด renew ที่ 1 s และมี renew ค้างได้ทีละ 1 ตัว ถ้าไม่มี renew ผ่านเลยเกิน 1.8 s จะหยุดพร้อมแจ้งเหตุ |
| อ่าน bus ระหว่างเดิน | gateway ตอบ 409 ให้ `GetBusServosPulse` และ `/servo-status` ส่วนหน้าเว็บก็หยุด telemetry เมื่อ `bodyMoving()` |
| การ poll ที่ยังรันระหว่างเดิน | renew (400 ms), Heartbeat (ถ้ามีโหมดทำงาน), `GetAutoStandUpStatus` (600 ms) และ registry (10 s ซึ่งไม่เรียก Pi) |
| Shift ระหว่างกดค้าง | ใช้ token เดิมและส่ง `StartPCMovement` ทิศใหม่โดยไม่ stand ถูกต้อง |

**จากการอ่านโค้ด ยังไม่พบข้อผิดพลาดฝั่งเว็บที่ยืนยันได้ว่าทำให้เดินสะดุด** จึงไม่ได้แก้พฤติกรรมการเดิน เพราะถ้าเดาแก้โดยไม่มีหลักฐานจริง อาจทำให้เกิดปัญหาใหม่

### จุดที่น่าสงสัยและต้องใช้ข้อมูลจริงยืนยัน

1. **Pi จบการเดินเองเพราะ lease หมด** (`renewal_timeout`): renew ไปถึง Pi ช้าเกิน 1.8 s เช่น WiFi หน่วง หรือ JSON-RPC server ของ Pi ตอบช้าเพราะกำลังประมวลผล `GetAutoStandUpStatus`/Heartbeat อยู่ ถ้าเป็นกรณีนี้ จะเห็นได้จาก trace (`gapMs` หรือ `ms` สูง) และจาก probe (phase ออกจาก walking ทั้งที่ยังกดค้าง)
2. **Pi ยังรายงาน walking แต่หุ่นหยุดให้เห็น**: ปัญหาอยู่ใน gait player ฝั่ง Pi เช่น ช่วงต่อระหว่างรอบ หรือการ stand ระหว่างรอบ ไม่ใช่ที่เว็บ ต้องดู `pc_movement.py`
3. **หุ่นหลุดจาก discovery**: ถ้า Pi ไม่ตอบ UDP discovery นานเกิน 30 s ระหว่างเดิน gateway จะตอบ `ROBOT_STALE` ให้ renew ทำให้หยุด และจะเห็นเป็น `ok:false code:ROBOT_STALE` ใน trace
4. **ความต่างพื้นฐานระหว่างจอยกับเว็บ**: `joystick.service` เล่น action ใน process ของมันเอง ไม่ได้ผ่าน `pc_movement.py` จึงอาจเป็นคนละ gait loop ถ้าเป็นแบบนั้น การที่จอยเดินต่อเนื่องไม่ได้แปลว่า PC movement API ต่อเนื่องด้วย

## สิ่งที่เพิ่มในรอบนี้ (เครื่องมือเก็บหลักฐาน ไม่สั่งหุ่นขยับ)

1. **`backend/scripts/walk-probe.cjs`**: เรียกเฉพาะ `GetPCMovementStatus` ซึ่งเป็นการอ่านอย่างเดียว ทุก 150 ms แล้วพิมพ์ทุกครั้งที่ active/phase/direction/error เปลี่ยน พร้อมบอกว่าสถานะก่อนหน้าค้างอยู่นานเท่าไร และพิมพ์เตือนเมื่อ Pi ตอบช้าเกิน 300 ms
2. **Trace ใน gateway (เปิดเฉพาะเมื่อตั้ง `MOVEMENT_TRACE`)**: บันทึก start/renew/stop ทุกครั้งลงไฟล์ บรรทัดละ 1 JSON ได้แก่ `gapMs` (ระยะห่างจากคำขอก่อนหน้าของการกดครั้งเดียวกัน ซึ่งบอกได้ว่าค้างที่ browser หรือเครือข่าย), `ms` (เวลาที่ gateway กับ Pi ใช้ตอบ), `ok` และ `code` ถ้าไม่ตั้ง env นี้ พฤติกรรมจะเหมือนเดิมทุกอย่าง
3. เทสต์ใหม่ 1 ข้อสำหรับ trace ตอนนี้ `npm test` ผ่าน 314/314 แต่เป็น mock ทั้งหมด

## ขั้นตอนทดสอบร่วมกัน (ผู้ใช้เป็นคนบังคับ ไม่มีการสั่งเดินอัตโนมัติ)

เตรียมพื้นที่ให้โล่ง มีคนคอยจับหุ่น และพร้อมกด Stop

1. รัน gateway พร้อมเปิด trace:
   ```powershell
   $env:MOVEMENT_TRACE = "movement-trace.jsonl"; npm start
   ```
2. เปิด terminal ที่สองแล้วรัน probe (เปลี่ยน IP เป็นของหุ่น):
   ```powershell
   node backend/scripts/walk-probe.cjs 192.168.0.205
   ```
3. ในเทอร์มินัลที่ SSH เข้า Pi ให้รัน log ของ service ที่รับ API ค้างไว้:
   ```bash
   journalctl -f -u tonypi.service
   ```
4. บนเว็บ ให้เปิด Manual PC แล้วกด W ค้างประมาณ 10 วินาที จดเวลาคร่าวๆ ที่เห็นหุ่นสะดุด จากนั้นปล่อยปุ่ม
5. ทำซ้ำ 2 ถึง 3 ครั้ง แล้วกด Ctrl+C ที่ probe
6. ส่งกลับมาให้ผม:
   - output ของ probe
   - ไฟล์ `movement-trace.jsonl`
   - journal ของ Pi ช่วงเดียวกัน
   - บรรทัด `last hold: … longest gap …` ที่แสดงบนหน้าเว็บ
   - ไฟล์ `pc_movement.py` และ `CLAUDE_LIVE_MOVEMENT_INVESTIGATION.md`

## วิธีอ่านผล

| สิ่งที่เห็น | ความหมาย |
| --- | --- |
| trace มี `gapMs` ของ renew เกิน 1000 ms | renew ค้างที่ browser หรือเครือข่ายก่อนถึง gateway เป็นปัญหาฝั่งเว็บหรือเครื่อง PC |
| `gapMs` ปกติ (~400) แต่ `ms` สูง หรือ `ok:false` | Pi ตอบช้าหรือปฏิเสธ ให้ดู `code` และ journal |
| probe เห็น phase ออกจาก walking หรือมี `error` ทั้งที่ยังกดค้าง | Pi จบการเดินเอง ให้ดูเหตุผลใน journal |
| probe เห็น walking ต่อเนื่องและ trace ปกติ แต่หุ่นหยุดให้เห็น | ปัญหาอยู่ใน gait loop ฝั่ง Pi ไม่ใช่เว็บ |

จะสรุปว่าแก้หายแล้วได้ก็ต่อเมื่อทดสอบกับหุ่นจริงแล้วผ่าน ได้ผลเป็น probe ที่เห็น walking ต่อเนื่อง, trace ที่ไม่มี gap เกิน และผู้ทดสอบเห็นหุ่นเดินไม่สะดุด
