import React, { useState } from 'react';
import { useT } from '../../../i18n.jsx';
import { prepareImage } from '../../../lib/prepareImage.js';
import * as api from '../../../lib/northboundAssistApi.js';
import { KIND_LABELS } from './labels.js';
import { personLabel, slotKey, slotLabel, uploadSlots } from './documentSlots.js';
import DocumentLink from './DocumentLink.jsx';
import FilePreview from './FilePreview.jsx';

export default function AssistFiles({ record, options, run, busy, onPreview, onSubmit }) {
  const { t } = useT();
  const [preview, setPreview] = useState(null);
  const [failures, setFailures] = useState([]);
  const [requestId, setRequestId] = useState(record.pendingRequests?.[0]?.requestId || '');
  const pending = record.pendingRequests?.find(row => row.requestId === requestId);
  const scoped = record.formVersion === 2;
  const draft = record.status === 'draft';
  const slots = uploadSlots(record, pending);
  const groups = new Map();
  const keyFor = slot => scoped ? slotKey(slot) : slot.kind;
  const documents = (record.documents || []).filter(doc => doc.status !== 'removed' && (draft || doc.requestId === requestId));
  const unmatched = documents.filter(doc => !slots.some(slot => keyFor(doc) === keyFor(slot)));
  for (const slot of slots) {
    const id = slot.personId ?? null;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(slot);
  }

  async function upload(slot, files) {
    setFailures(current => current.filter(file => file.key !== keyFor(slot)));
    await run(async updateRecord => {
      for (const file of files) {
        try {
          const prepared = await prepareImage(file);
          const stored = await api.uploadDocument(record.id, prepared, options);
          const doc = await api.addDocument(record.id, {
            cfid: stored.cfid, kind: slot.kind, clientRequestId: crypto.randomUUID(),
            ...(scoped ? { personId: slot.personId ?? null, side: slot.side || '' } : {}),
            ...(draft ? {} : { requestId }),
          }, options);
          updateRecord(current => ({ ...current, documents: [...(current.documents || []).filter(item => item.id !== doc.id), doc] }));
        } catch (error) {
          const reason = t(error.message === 'attachment_too_large' ? '附件超過大小限制' : '操作失敗，請重試');
          setFailures(current => [...current, { key: keyFor(slot), name: file.name, reason }]);
        }
      }
      return api.getCase(record.id, options);
    });
  }

  function fileRow(doc) {
    return <div className="assist-file" key={doc.id}><DocumentLink document={doc} onPreview={setPreview} />
      <button type="button" disabled={busy} aria-label={t('移除文件：{name}', { name: doc.name })}
        onClick={() => run(async () => { await api.removeDocument(record.id, doc.id, options); return api.getCase(record.id, options); })}>
        {t('移除')}</button></div>;
  }

  function slotCard(slot) {
    const key = keyFor(slot);
    const label = scoped ? slotLabel(slot, t) : t(KIND_LABELS[slot.kind]);
    const files = documents.filter(doc => keyFor(doc) === key);
    const complete = files.some(doc => ['uploaded', 'accepted'].includes(doc.status));
    return <div className="assist-upload-kind" key={key}>
      <label><strong>{label}</strong>
        {scoped && <small className={complete ? 'assist-complete' : 'nb-muted'}>
          {complete ? t('已上傳') : slot.required ? t('待上傳') :
            slot.kind === 'inspection_cert' ? t('選填（車齡滿 6 年或以上適用）') : t('選填')}
        </small>}
        <input aria-label={label} type="file" accept="image/*,.pdf" multiple disabled={busy}
          onChange={event => { const files = [...event.target.files]; event.target.value = ''; if (files.length) upload(slot, files); }} /></label>
      {files.map(fileRow)}
      {failures.filter(file => file.key === key).map((file, index) => <p role="alert" className="nb-error assist-file-failure" key={index}>
        {t('上傳失敗：{name}（{reason}）', file)}</p>)}
    </div>;
  }

  return <section className="nb-card"><h3>{t('上傳與預覽')}</h3>
    {!draft && <label className="nb-field">{t('待補件')}<select aria-label={t('待補件')} value={requestId} disabled={busy}
      onChange={event => { setRequestId(event.target.value); setFailures([]); }}>
      {(record.pendingRequests || []).map(row => <option key={row.requestId} value={row.requestId}>{row.requestId} · {row.note}</option>)}
    </select></label>}
    {scoped && draft && !slots.length && <p className="nb-alert" role="alert">{t('未能取得文件清單，請重新開啟草稿。')}</p>}
    {[...groups].map(([id, items]) => {
      const title = scoped ? personLabel(record, id, t) : undefined;
      return <section key={id ?? 'owner'} aria-label={title} className="assist-upload-group">
        {scoped && <h4>{title}</h4>}
        <div className="assist-upload-grid">{items.sort((a, b) => Number(!a.side) - Number(!b.side)).map(slotCard)}</div>
      </section>;
    })}
    {scoped && !!unmatched.length && <section className="assist-upload-group">
      <h4>{t('未分格的舊文件')}</h4><p className="nb-muted">{t('這些文件未計入所需頁面，請核對後在對應位置重新上傳。')}</p>
      {unmatched.map(fileRow)}
    </section>}
    <div className="assist-actions"><button type="button" disabled={busy} onClick={onPreview}>{t('預覽申請')}</button>
      {!draft && <button className="nb-primary" type="button" disabled={busy || !pending} onClick={() => onSubmit(requestId)}>{t('代提交補件')}</button>}
    </div>
    {preview && <FilePreview key={preview.cfid} document={preview} options={options} onClose={() => setPreview(null)} />}
  </section>;
}
