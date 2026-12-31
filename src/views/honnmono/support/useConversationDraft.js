import { useEffect, useRef } from 'react';
import { prepareImage } from '../../../lib/prepareImage.js';
import { SUPPORT_IMAGES_PER_MESSAGE } from '../../../lib/supportConfig.js';

const empty = { text: '', files: [], preparing: false, error: null };

function createDraft() {
  let state = empty, queue = null, generation = 0;
  const listeners = new Set();
  function update(changes) {
    state = { ...state, ...changes };
    listeners.forEach(listener => listener());
  }
  function attach(selected, maxMb) {
    if (!selected.length) return;
    const version = generation;
    update({ preparing: true });
    const task = (queue || Promise.resolve()).then(async () => {
      if (version !== generation) return;
      update({ error: null });
      const imageCount = [...state.files.map(item => item.file), ...selected]
        .filter(file => file.type.startsWith('image/')).length;
      if (imageCount > SUPPORT_IMAGES_PER_MESSAGE) {
        update({ error: ['每則訊息最多可附 {count} 張圖片', { count: SUPPORT_IMAGES_PER_MESSAGE }] });
        return;
      }
      const prepared = await Promise.all(selected.map(prepareImage));
      if (version !== generation) return;
      if (prepared.some(file => file.size > maxMb * 1024 * 1024)) {
        update({ error: ['附件不可超過 {size} MB', { size: maxMb }] });
        return;
      }
      update({ files: [...state.files, ...prepared.map(file => ({ file, url: URL.createObjectURL(file) }))] });
    }).catch(() => {
      if (version === generation) update({ error: ['無法讀取附件，請重試'] });
    });
    queue = task;
    task.then(() => {
      if (queue === task) { queue = null; update({ preparing: false }); }
    });
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => state,
    setText: text => update({ text }),
    attach,
    remove(url) {
      URL.revokeObjectURL(url);
      update({ files: state.files.filter(item => item.url !== url) });
    },
    clear() {
      generation++;
      queue = null;
      state.files.forEach(item => URL.revokeObjectURL(item.url));
      update(empty);
    },
  };
}

// The workspace owns the object URLs, including images still being prepared in another chat.
export function useConversationDraft(id) {
  const drafts = useRef(new Map()).current;
  useEffect(() => () => {
    drafts.forEach(draft => draft.clear());
  }, [drafts]);
  if (id == null) return null;
  if (!drafts.has(id)) {
    const draft = createDraft();
    // Preserve any follow-up text typed while the first send was in flight.
    draft.moveTo = conversationId => {
      if (drafts.get(id) !== draft || drafts.has(conversationId)) return;
      drafts.set(conversationId, draft);
      drafts.delete(id);
    };
    drafts.set(id, draft);
  }
  return drafts.get(id);
}
