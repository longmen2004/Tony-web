// Virtual folder organizer for Actions → Library (Custom Actions Explorer).
// Stored in this browser's localStorage so folders work without changing Pi firmware;
// the actual action files stay in UserActions/*.d6a on the robot.

export const CUSTOM_FOLDERS_KEY = 'rcsa.studio.customFolders';
const BAD_NAME_CHARS = /[/\\<>:"|?*\x00-\x1f]/;

export function emptyFolders() {
  return { folders: [], actionFolders: {} };
}

export function cleanFolderName(raw) {
  const name = String(raw ?? '').trim();
  if (!name || name.length > 64 || name === '.' || name === '..' || BAD_NAME_CHARS.test(name)) return '';
  return name;
}

export function loadCustomFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_FOLDERS_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return emptyFolders();
    const folders = Array.isArray(raw.folders)
      ? raw.folders
          .filter(f => f && typeof f.id === 'string' && f.id && f.id !== 'root' && cleanFolderName(f.name))
          .map(f => ({
            id: f.id,
            name: cleanFolderName(f.name),
            parentId: typeof f.parentId === 'string' && f.parentId ? f.parentId : 'root',
            updatedAt: typeof f.updatedAt === 'string' ? f.updatedAt : ''
          }))
      : [];
    const validIds = new Set(['root', ...folders.map(f => f.id)]);
    for (const f of folders) {
      if (!validIds.has(f.parentId) || f.parentId === f.id) f.parentId = 'root';
    }
    const actionFolders = {};
    if (raw.actionFolders && typeof raw.actionFolders === 'object') {
      for (const [name, folderId] of Object.entries(raw.actionFolders)) {
        if (typeof name === 'string' && name && typeof folderId === 'string' && validIds.has(folderId) && folderId !== 'root') {
          actionFolders[name] = folderId;
        }
      }
    }
    return { folders, actionFolders };
  } catch {
    return emptyFolders();
  }
}

export function saveCustomFolders(data) {
  try {
    localStorage.setItem(CUSTOM_FOLDERS_KEY, JSON.stringify({
      folders: data?.folders || [],
      actionFolders: data?.actionFolders || {}
    }));
  } catch { /* storage unavailable */ }
}

export function createFolder(data, rawName, parentId = 'root') {
  const name = cleanFolderName(rawName);
  if (!name) return { data, error: 'Enter a valid folder name (no / \\ : * ? " < > |).' };
  const parent = parentId === 'root' || data.folders.some(f => f.id === parentId) ? parentId : 'root';
  const duplicate = data.folders.some(f => f.parentId === parent && f.name.toLowerCase() === name.toLowerCase());
  if (duplicate) return { data, error: `A folder named "${name}" already exists here.` };
  const id = `fld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const folder = { id, name, parentId: parent, updatedAt: new Date().toISOString().slice(0, 10) };
  return { data: { ...data, folders: [...data.folders, folder] }, folder, error: null };
}

export function renameFolder(data, folderId, rawName) {
  const name = cleanFolderName(rawName);
  if (!name) return { data, error: 'Enter a valid folder name.' };
  const target = data.folders.find(f => f.id === folderId);
  if (!target) return { data, error: 'Folder not found.' };
  const duplicate = data.folders.some(f => f.id !== folderId && f.parentId === target.parentId && f.name.toLowerCase() === name.toLowerCase());
  if (duplicate) return { data, error: `A folder named "${name}" already exists here.` };
  const updatedAt = new Date().toISOString().slice(0, 10);
  return {
    data: { ...data, folders: data.folders.map(f => (f.id === folderId ? { ...f, name, updatedAt } : f)) },
    error: null
  };
}

export function descendantFolderIds(data, folderId) {
  const ids = new Set([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of data.folders) {
      if (ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        changed = true;
      }
    }
  }
  return ids;
}

// Deletes the folder and its subfolders; actions inside are safely moved back to Custom root.
export function deleteFolder(data, folderId) {
  if (!folderId || folderId === 'root') return data;
  const drop = descendantFolderIds(data, folderId);
  const folders = data.folders.filter(f => !drop.has(f.id));
  const actionFolders = {};
  for (const [name, fId] of Object.entries(data.actionFolders || {})) {
    if (!drop.has(fId)) actionFolders[name] = fId;
  }
  return { folders, actionFolders };
}

export function moveActionToFolder(data, actionName, folderId = 'root') {
  if (!actionName) return data;
  const next = { ...(data.actionFolders || {}) };
  if (!folderId || folderId === 'root' || !data.folders.some(f => f.id === folderId)) {
    delete next[actionName];
  } else {
    next[actionName] = folderId;
  }
  return { ...data, actionFolders: next };
}

export function renameActionFolderRef(data, oldName, newName) {
  if (!oldName || !newName || oldName === newName) return data;
  const folderId = data.actionFolders?.[oldName];
  if (!folderId) return data;
  const next = { ...data.actionFolders };
  delete next[oldName];
  next[newName] = folderId;
  return { ...data, actionFolders: next };
}

export function removeActionFolderRef(data, actionName) {
  if (!actionName || !data.actionFolders?.[actionName]) return data;
  const next = { ...data.actionFolders };
  delete next[actionName];
  return { ...data, actionFolders: next };
}

export function folderOfAction(data, actionName) {
  const fId = data?.actionFolders?.[actionName];
  return fId && data.folders.some(f => f.id === fId) ? fId : 'root';
}

export function folderPath(data, folderId) {
  const trail = [];
  const seen = new Set();
  let cur = folderId;
  while (cur && cur !== 'root' && !seen.has(cur)) {
    seen.add(cur);
    const f = data?.folders?.find(x => x.id === cur);
    if (!f) break;
    trail.unshift(f);
    cur = f.parentId;
  }
  return [{ id: 'root', name: 'Custom' }, ...trail];
}

export function folderPathText(data, folderId) {
  return folderPath(data, folderId).map(f => f.name).join(' / ');
}

export function folderItemCount(data, folderId, actionNames) {
  const subFolders = (data?.folders || []).filter(f => f.parentId === folderId).length;
  const subActions = (actionNames || []).filter(name => folderOfAction(data, name) === folderId).length;
  return subFolders + subActions;
}
