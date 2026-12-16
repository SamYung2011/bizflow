import React, { useEffect, useRef, useState } from 'react';
import ImageViewer from '../../../components/ImageViewer.jsx';
import { fileUrl } from '../../../lib/supportApi.js';
import { SUPPORT_PAGE_SIZE } from '../../../lib/supportConfig.js';

export const imageKey = (message, index) => `${message.clientMsgId || message.id}:${index}`;

function conversationImages(messages) {
  return messages.flatMap(message => {
    if (message.msgType !== 'image') return [];
    return (message.files || message.attachments || []).map((item, index) => ({
      key: imageKey(message, index), name: item.name, file: message.files ? item : null,
      cfid: item.cfid, url: item.url,
    }));
  });
}

export default function SupportImageGallery({ messages, selected, select, options, hasOlder, loadOlder }) {
  const images = conversationImages(messages);
  const index = images.findIndex(item => item.key === selected);
  const { name, file, cfid, url } = images[index] || {};
  const [result, setResult] = useState(null), [attempt, setAttempt] = useState(0);
  const seeking = useRef(null);
  useEffect(() => () => { seeking.current = null; }, [selected]);
  useEffect(() => {
    if (!file && !cfid) return;
    const controller = new AbortController();
    let ownedUrl;
    async function load() {
      try {
        ownedUrl = file ? URL.createObjectURL(file) : await fileUrl({ cfid, name, url }, { ...options, signal: controller.signal });
        if (controller.signal.aborted) URL.revokeObjectURL(ownedUrl);
        else setResult({ selected, source: file || cfid, src: ownedUrl });
      } catch {
        if (!controller.signal.aborted) setResult({ selected, source: file || cfid, error: true });
      }
    }
    load();
    return () => { controller.abort(); if (ownedUrl) URL.revokeObjectURL(ownedUrl); };
  }, [selected, file, cfid, name, url, options, attempt]);

  async function previous() {
    if (index > 0) { select(images[index - 1].key); return; }
    if (!hasOlder || seeking.current) return;
    seeking.current = selected;
    let before = messages[0]?.id;
    try {
      while (before && seeking.current === selected) {
        const page = await loadOlder(before);
        if (seeking.current !== selected) return;
        const previousImage = conversationImages(page).at(-1);
        if (previousImage) { select(previousImage.key); return; }
        if (page.length < SUPPORT_PAGE_SIZE) return;
        before = page[0].id;
      }
    } finally { if (seeking.current === selected) seeking.current = null; }
  }
  const current = result?.selected === selected && result.source === (file || cfid) ? result : null;
  return <ImageViewer src={current?.src} name={name} error={current?.error}
    onError={() => setResult({ selected, source: file || cfid, error: true })}
    onRetry={() => { setResult(null); setAttempt(value => value + 1); }}
    onPrevious={index > 0 || hasOlder ? previous : null}
    onNext={index >= 0 && index + 1 < images.length ? () => select(images[index + 1].key) : null}
    onClose={() => select(null)} />;
}
