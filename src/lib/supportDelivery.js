// Uploads keep their original positions and cfids across attempts. A message can
// be posted only after every attachment is ready, with the same clientMsgId.
export async function deliverReply(entry, { upload, post, changed, sent }) {
  const slots = entry.files.map(() => ({ state: 'pending', attachment: null }));
  let state = 'uploading';
  function publish() {
    changed({ ...entry, state, uploadStates: slots.map(slot => slot.state), retry });
  }
  async function sendMessage(fromState) {
    if (state !== fromState || slots.some(slot => slot.state !== 'ready')) return;
    state = 'sending';
    publish();
    let saved;
    try {
      saved = await post({ clientMsgId: entry.clientMsgId, msgType: entry.msgType,
        content: entry.content, attachments: slots.map(slot => slot.attachment) });
    } catch {
      state = 'failed';
      publish();
      return;
    }
    state = 'sent';
    sent(saved);
  }
  async function uploadFile(index) {
    const slot = slots[index];
    slot.state = 'uploading';
    publish();
    try {
      slot.attachment = await upload(entry.files[index]);
      slot.state = 'ready';
    } catch {
      slot.state = 'failed';
    }
    publish();
  }
  async function retry(index) {
    if (index === undefined) {
      await sendMessage('failed');
    } else if (slots[index]?.state === 'failed') {
      await uploadFile(index);
      await sendMessage('uploading');
    }
  }
  for (let index = 0; index < slots.length; index++) await uploadFile(index);
  await sendMessage('uploading');
}
