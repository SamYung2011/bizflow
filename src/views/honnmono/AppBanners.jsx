import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../i18n.jsx';
import { useAppEmbedVisible } from '../../lib/appEmbedVisibility.js';
import { formatFeedbackTime } from '../../lib/honnmonoAdmin.js';
import { bannerEndMin, bannerLimitMb, bannerStates, bannerTimes, hongKongInput, listBanners, moveBanner,
  reorderBanners, saveBanner, toggleBanner, uploadBanner } from '../../lib/bannerApi.js';
import './banners.css';

function BannerEditor({ row, options, onSaved, onCancel }) {
  const { t } = useT();
  const [name, setName] = useState(row?.name ?? '');
  const [imageUrl, setImage] = useState(row?.imageUrl ?? '');
  const [webLink, setLink] = useState(row?.webLink ?? '');
  const [start, setStart] = useState();
  const [end, setEnd] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function upload(file) {
    if (!file) return;
    setError('');
    if (file.size > bannerLimitMb * 1024 * 1024) { setError('圖片不能超過 5 MB'); return; }
    setBusy(true);
    try { setImage((await uploadBanner(file, options)).url); }
    catch { setError('圖片上傳失敗，請重試'); }
    finally { setBusy(false); }
  }
  async function submit(event) {
    event.preventDefault();
    const times = bannerTimes(row, start, end);
    const endInput = event.currentTarget.elements.endTime;
    endInput.min = bannerEndMin(times);
    if (!endInput.reportValidity()) return;
    const body = { name: name.trim(), imageUrl: imageUrl.trim(), webLink: webLink.trim(),
      ...times };
    setBusy(true); setError('');
    try {
      const patch = row ? Object.fromEntries(Object.entries(body).filter(([key, value]) => row[key] !== value)) : body;
      await saveBanner(row?.id, patch, options);
      await onSaved();
    } catch { setError('儲存失敗，請檢查欄位後重試'); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="banner-form">
    <h2>{t(row ? '編輯橫幅' : '新增橫幅')}</h2>
    <fieldset disabled={busy}>
      <label>{t('名稱')}<input required maxLength={50} value={name} onChange={e => setName(e.target.value)}/></label>
      <label>{t('上傳圖片')}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
        const file = e.target.files[0]; e.target.value = ''; upload(file);
      }}/><small>{t('建議尺寸 1062 × 468 px')}</small></label>
      <label>{t('圖片網址')}<input type="url" required pattern="https://.+" value={imageUrl} onChange={e => setImage(e.target.value)}/></label>
      <label>{t('活動網址')}<input type="url" pattern="https?://.+" maxLength={255} value={webLink} onChange={e => setLink(e.target.value)}/></label>
      <label>{t('開始時間（香港）')}<input type="datetime-local" step="60" value={start ?? hongKongInput(row?.startTime)} onChange={e => setStart(e.target.value)}/></label>
      <label>{t('結束時間（香港）')}<input type="datetime-local" name="endTime" step="60"
        min={bannerEndMin(bannerTimes(row, start, end))} value={end ?? hongKongInput(row?.endTime)} onChange={e => setEnd(e.target.value)}/></label>
      <div><button type="submit">{t(busy ? '處理中…' : '儲存')}</button> <button type="button" onClick={onCancel}>{t('取消')}</button></div>
    </fieldset>
    {error && <p role="alert">{t(error)}</p>}
  </form>;
}

function Workspace({ session }) {
  const { t, lang } = useT();
  const visible = useAppEmbedVisible();
  const options = { accessToken: session.access_token };
  const list = useQuery({ queryKey: ['appBanners', session.user.email],
    queryFn: ({ signal }) => listBanners({ ...options, signal }), enabled: visible });
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const rows = list.data?.items || [];
  async function change(action) {
    setSaving(true); setError('');
    try { await action(); }
    catch { setError('更新失敗，請重試'); }
    finally { await list.refetch(); setSaving(false); }
  }
  return <section className="banner-page">
    <header><h1>{t('APP 橫幅')}</h1><button disabled={saving || editor !== null} onClick={() => setEditor('new')}>{t('新增橫幅')}</button></header>
    {editor !== null && <BannerEditor key={editor.id ?? 'new'} row={editor === 'new' ? null : editor} options={options}
      onCancel={() => setEditor(null)} onSaved={async () => { await list.refetch(); setEditor(null); }}/>}
    {error && <p role="alert">{t(error)}</p>}
    {list.isError ? <p role="alert">{t('載入失敗，請重試')} <button onClick={() => list.refetch()}>{t('重試')}</button></p>
      : list.isPending ? <p>{t('載入橫幅…')}</p>
      : !rows.length ? <p>{t('暫無橫幅')}</p>
      : <div className="banner-table"><table><thead><tr>
        {['圖片', '名稱', '活動網址', '開始時間（香港）', '結束時間（香港）', '狀態', '操作'].map(label => <th key={label}>{t(label)}</th>)}
      </tr></thead><tbody>{rows.map((row, i) => <tr key={row.id}>
        <td><img src={row.imageUrl} alt={row.name}/></td><th scope="row">{row.name}</th>
        <td>{row.webLink ? <a href={row.webLink} target="_blank" rel="noreferrer">{row.webLink}</a> : '—'}</td>
        <td>{formatFeedbackTime(row.startTime, lang, 'ms', 'minute')}</td><td>{formatFeedbackTime(row.endTime || null, lang, 'ms', 'minute')}</td><td>{t(bannerStates[row.state])}</td>
        <td><fieldset disabled={saving || editor !== null} aria-label={row.name}>
          <button disabled={i === 0} onClick={() => change(() => reorderBanners(moveBanner(rows,i,-1),options))}>{t('上移')}</button>
          <button disabled={i === rows.length-1} onClick={() => change(() => reorderBanners(moveBanner(rows,i,1),options))}>{t('下移')}</button>
          <button onClick={() => change(() => toggleBanner(row,options))}>{t(row.status === 1 ? '下架' : '上架')}</button>
          <button onClick={() => setEditor(row)}>{t('編輯')}</button>
        </fieldset></td></tr>)}</tbody></table></div>}
  </section>;
}

export default function AppBanners({ session }) {
  const { t } = useT();
  if (!session?.access_token || !session?.user?.email) return <div role="alert">{t('未登入或沒有主站權限')}</div>;
  return <Workspace key={session.user.id || session.user.email} session={session}/>;
}
