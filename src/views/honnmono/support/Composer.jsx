import React, { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useT } from '../../../i18n.jsx';
import SupportIcon from './SupportIcon.jsx';
import { fileSize } from './format.js';

function transferredImages(data) {
  const files = Array.from(data.files);
  return (files.length ? files : Array.from(data.items || [], item => item.getAsFile()))
    .filter(file => file?.type.startsWith('image/'));
}

export default function Composer({ draft, closed, limits, onSend, children }) {
  const { t } = useT();
  const { text, files, error, preparing } = useSyncExternalStore(draft.subscribe, draft.snapshot, draft.snapshot);
  const input = useRef(null), textarea = useRef(null);
  useLayoutEffect(() => {
    if (textarea.current) { textarea.current.style.height = 'auto'; textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 150)}px`; }
  }, [text]);
  function attach(selected) {
    if (!closed) draft.attach(selected, limits.attachmentMaxMb);
  }
  function submit(event) {
    event.preventDefault();
    const { text, files, preparing } = draft.snapshot();
    if (closed || preparing || !text.trim() && !files.length) return;
    onSend({ content: text.trim(), files: files.map(item => item.file) });
    draft.clear();
    textarea.current.focus();
  }
  return <div className="support-reply-area" onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  }} onDrop={event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    attach(transferredImages(event.dataTransfer));
  }}>
    {children}
    {closed ? <div className="support-closed"><SupportIcon name="check" /><div><strong>{t('此會話已結束')}</strong><span>{t('記錄已保留，使用者再次聯絡會開啟新會話')}</span></div></div>
    : <form className="support-composer" onSubmit={submit}>
      {files.length > 0 && <div className="support-attachment-previews">{files.map(({ file, url }) => <div key={url}>
        {file.type.startsWith('image/') ? <img src={url} alt={file.name} /> : <span><SupportIcon name="file" />{file.name}<small>{fileSize(file.size)}</small></span>}
        <button type="button" aria-label={t('移除附件：{name}', { name: file.name })} onClick={() => draft.remove(url)}><SupportIcon name="close" size={14} /></button>
      </div>)}</div>}
      {error && <div className="support-error" role="alert">{t(...error)}</div>}
      <div className="support-compose-row">
        <input hidden ref={input} type="file" multiple onChange={event => { attach([...event.target.files]); event.target.value = ''; }} />
        <button type="button" className="support-icon-button" aria-label={t('加入圖片或檔案')} disabled={preparing} onClick={() => input.current.click()}><SupportIcon name="clip" /></button>
        <textarea ref={textarea} rows={1} value={text} placeholder={t('回覆使用者…')} aria-label={t('回覆使用者')}
          onPaste={event => {
            const images = transferredImages(event.clipboardData);
            if (images.length) { event.preventDefault(); attach(images); }
          }} onChange={event => draft.setText(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) submit(event);
          }} />
        <button type="submit" className="support-send" disabled={preparing || !text.trim() && !files.length} aria-label={t('傳送訊息')}><SupportIcon name="send" size={20} /></button>
      </div>
      <div className="support-composer-hint"><span>{t(preparing ? '正在處理附件…' : 'Enter 傳送 · Shift + Enter 換行')}</span><span>{t('以客服身分回覆')}</span></div>
    </form>}
  </div>;
}
