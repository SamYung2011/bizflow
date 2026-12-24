import React, { useEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n.jsx';
import { formatFeedbackTime } from '../../../lib/honnmonoAdmin.js';
import * as api from '../../../lib/northboundApi.js';
import { DriverFields, driverBody, fieldLimit, initialDrivers } from './AssistForm.jsx';
import Files from './Files.jsx';
import FilePreview from './FilePreview.jsx';
import { KINDS, KIND_LABELS, RESULT_LABELS, STAGES, STAGE_LABELS, TYPE_LABELS } from './labels.js';

const display = value => value == null || value === '' ? '—' : String(value);
const triValue = value => value == null ? '' : String(value);
const parseTri = value => value === '' ? null : value === 'true';

function Line({ label, value }) {
  return <div className="nb-info-line"><span>{label}</span><strong>{display(value)}</strong></div>;
}

function EditLine({ label, value, save, start, body, control }) {
  const { t } = useT();
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const box = useRef(null);
  const editing = draft !== null;
  useEffect(() => { if (editing) box.current.querySelector('input, select').focus(); }, [editing]);
  if (!save) return <Line label={label} value={value} />;

  async function commit(leaving) {
    if (saving.current || draft === null) return;
    const invalid = box.current.querySelector(':invalid');
    if (invalid) {
      if (leaving) setDraft(null); else invalid.reportValidity();
      return;
    }
    const request = body(draft);
    if (!request || JSON.stringify(request) === JSON.stringify(body(start()))) { setDraft(null); return; }
    saving.current = true; setBusy(true); setError('');
    try { await save(request); }
    catch { setError(t('操作失敗，請重試')); }
    setDraft(null); saving.current = false; setBusy(false);
  }
  function keyDown(event) {
    if (event.key === 'Enter') { event.preventDefault(); commit(false); }
    if (event.key === 'Escape' && !saving.current) setDraft(null);
  }
  return <div className="nb-info-line"><span>{label}</span>
    {editing ? <fieldset ref={box} className="assist-fields nb-inline-edit" disabled={busy} onKeyDown={keyDown}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) commit(true); }}>
      {control(draft, setDraft)}</fieldset>
      : <strong title={t('雙擊修改')} onDoubleClick={() => { setError(''); setDraft(start()); }}>{display(value)}</strong>}
    {error && <small role="alert" className="nb-alert">{error}</small>}
  </div>;
}

function TextLine({ label, value, limit, field, save, required = false }) {
  const [group, key] = field;
  return <EditLine label={label} value={value} save={save} start={() => value || ''}
    body={text => ({ [group]: { [key]: text } })}
    control={(text, setText) => <span className="nb-field"><input aria-label={label} maxLength={limit}
      required={required} pattern={required ? '.*\\S.*' : undefined}
      value={text} onChange={event => setText(event.target.value)} /></span>} />;
}

function TriSelect({ label, value, onChange, t }) {
  return <label className="nb-field">{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">{t('待核對')}</option><option value="true">{t('是')}</option><option value="false">{t('否')}</option>
  </select></label>;
}

function Timeline({ record, t, lang }) {
  const active = STAGES.findIndex(([code]) => code === record.status);
  const notices = (record.events || []).filter(event => event.type === 'notice' && event.text);
  return <section className="nb-card"><h3>{t('辦理進度')}</h3>
    <ol className="nb-timeline">{STAGES.map(([code, name], index) => <li key={code}
      className={index < active ? 'is-complete' : index === active ? 'is-current' : ''}>
      <span className="nb-step-dot" /><span>{t(name)}</span>
      {index === active && record.stageNote && <small>{record.stageNote}</small>}
    </li>)}</ol>
    {!!notices.length && <div className="nb-notices"><h4>{t('通知')}</h4>{notices.map(event =>
      <p key={event.id}>{event.text}<small>{formatFeedbackTime(event.createdAt, lang)}</small></p>)}</div>}
    {record.status === 'result' && <div className="nb-result">
      <strong>{t(RESULT_LABELS[record.result] || '官方結果')}</strong>
      {record.result === 'approved' && record.qualifiedUntil && <span>{t('有效至')} {record.qualifiedUntil}</span>}
      {record.stageNote && <p>{record.stageNote}</p>}
    </div>}
  </section>;
}

export default function CaseDetail({ record, options, reload, lang, readOnly = false, onRecord }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [preview, setPreview] = useState(null);
  const [stage, setStage] = useState(STAGES.some(([code]) => code === record.status) ? record.status : 'submitted');
  const [stageNote, setStageNote] = useState('');
  const [result, setResult] = useState(record.result || '');
  const [resultDate, setResultDate] = useState(record.qualifiedUntil || '');
  const [wanted, setWanted] = useState([]);
  const [requestNote, setRequestNote] = useState('');
  const [notice, setNotice] = useState('');
  const [flagEdits, setFlagEdits] = useState({});
  const v2 = record.formVersion === 2;
  const save = onRecord && !readOnly ? async body => onRecord(await api.editCase(record.id, body, options)) : null;
  const saved = record.persons || [];
  const vehicle = record.vehicle || {};
  const requestKinds = v2 ? Object.entries(KIND_LABELS).filter(([kind]) =>
    record.persons?.length || !['driver_doc', 'driver_declaration'].includes(kind)) : KINDS;
  const flags = {
    freeService: triValue(record.freeService), renewalWindowOk: triValue(record.renewalWindowOk),
    renewalEmailOk: triValue(record.renewalEmailOk), renewalDataSame: triValue(record.renewalDataSame),
    qualifiedUntil: record.qualifiedUntil || '', ...flagEdits,
  };

  async function run(action) {
    setBusy(true); setError(''); setSuccess('');
    try { await action(); await reload(); setSuccess(t('已儲存')); }
    catch { setError(t('操作失敗，請重試')); }
    finally { setBusy(false); }
  }
  function openFile(document) { setPreview(document); }
  const updateFlag = (key, value) => setFlagEdits(current => ({ ...current, [key]: value }));
  const toggleKind = kind => setWanted(current => current.includes(kind) ? current.filter(value => value !== kind) : [...current, kind]);

  return <div className="nb-detail">
    <header className="nb-detail-head"><div><span>{t(TYPE_LABELS[record.kind] || '首次申請')}</span>
      <h2>{record.caseNo}</h2><p>{t(STAGE_LABELS[record.status] || (record.status === 'draft' ? '草稿 · 尚未提交' : '已取消'))}</p></div>
      <small>{t('最後動作')} {formatFeedbackTime(record.updatedAt, lang)}</small></header>
    {error && <p role="alert" className="nb-alert">{error}</p>}
    {success && <p role="status" className="nb-success">{success}</p>}
    <div className="nb-detail-grid">
      <section className="nb-card"><h3>{t('申請人')}</h3>
        <TextLine label={t('姓名')} value={record.applicant?.name} limit={fieldLimit('name')} field={['applicant', 'name']} save={save} />
        {v2 && <>
          <TextLine label={t('香港身份證號碼')} value={record.applicant?.idNo} limit={fieldLimit('idNo')} field={['applicant', 'idNo']} save={save} />
          <TextLine label={t('回鄉證號碼')} value={record.applicant?.hrpNo} limit={fieldLimit('hrpNo')} field={['applicant', 'hrpNo']} save={save} />
        </>}
        <TextLine label={t('香港電話')} value={record.applicant?.phoneHk} limit={fieldLimit('phoneHk')} field={['applicant', 'phoneHk']} save={save} />
        <TextLine label={t('內地電話')} value={record.applicant?.phoneCn} limit={fieldLimit('phoneCn')} field={['applicant', 'phoneCn']} save={save} />
        <TextLine label={t('香港聯絡地址')} value={record.applicant?.addressHk} limit={fieldLimit('addressHk')} field={['applicant', 'addressHk']} save={save} />
        <Line label={t('使用者電郵')} value={record.user?.email} />
      </section>
      <section className="nb-card"><h3>{t('申請車輛')}</h3>
        <TextLine label={t('車牌')} value={vehicle.plateNo} limit={255} field={['vehicle', 'plateNo']} save={save} required />
        <EditLine label={t('品牌與車款')} value={[vehicle.brand, vehicle.model].filter(Boolean).join(' ')} save={save}
          start={() => ({ brand: vehicle.brand || '', model: vehicle.model || '' })}
          body={value => ({ vehicle: Object.fromEntries(Object.entries(value).filter(([key, text]) => text !== (vehicle[key] || ''))) })}
          control={(value, setValue) => <>{[['brand', t('車輛品牌')], ['model', t('車款')]].map(([key, label]) =>
            <span className="nb-field" key={key}><input aria-label={label} maxLength={255} value={value[key]}
              onChange={event => setValue({ ...value, [key]: event.target.value })} /></span>)}</>} />
        <TextLine label={t('車輛顏色')} value={vehicle.color} limit={100} field={['vehicle', 'color']} save={save} />
        <EditLine label={t('指定司機配置')} value={record.driverMode} save={save}
          start={() => ({ driverMode: record.driverMode || '1+1', drivers: initialDrivers(saved) })}
          body={value => driverBody(value.driverMode, value.drivers, saved)}
          control={(value, setValue) => <DriverFields driverMode={value.driverMode} drivers={value.drivers} saved={saved}
            onMode={driverMode => setValue({ ...value, driverMode })} onDrivers={drivers => setValue({ ...value, drivers })} />} />
        {(record.persons || []).map((person, index) => <React.Fragment key={person.id}>
          <Line label={t('指定司機 {number}', { number: index + 1 })}
            value={`${person.name}${person.idNo ? ` · ${person.idNo}` : ''}`} />
          {v2 && <>
            <Line label={t('司機香港電話')} value={person.phoneHk} />
            <Line label={t('司機香港住址')} value={person.addressHk} />
          </>}
        </React.Fragment>)}
      </section>
    </div>
    <Timeline record={record} t={t} lang={lang} />
    <section className="nb-card"><h3>{t('申請文件')}</h3>
      <Files record={record} onPreview={openFile} busy={busy}
        onReview={record.submittedAt && !readOnly ? (docId, status, note) => run(() => api.reviewDocument(record.id, docId, { status, note }, options)) : null} />
    </section>
    {!!record.submittedAt && !readOnly && <div className="nb-detail-grid nb-actions">
      <section className="nb-card"><h3>{t('更新辦理階段')}</h3>
        <label className="nb-field">{t('階段')}<select value={stage} onChange={event => setStage(event.target.value)}>
          {STAGES.map(([code, label]) => <option key={code} value={code}>{t(label)}</option>)}
        </select></label>
        <label className="nb-field">{t('給使用者看的備註')}<textarea value={stageNote} onChange={event => setStageNote(event.target.value)} /></label>
        {stage === 'result' && <><label className="nb-field">{t('官方結果')}<select value={result} onChange={event => setResult(event.target.value)}>
          <option value="">{t('請選擇')}</option><option value="approved">{t('已批核')}</option>
          <option value="rejected">{t('未獲批准')}</option></select></label>
          {result === 'approved' && <label className="nb-field">{t('資格有效至')}<input type="date" value={resultDate} onChange={event => setResultDate(event.target.value)} /></label>}</>}
        <button className="nb-primary" type="button" disabled={busy || !record.submittedAt || (stage === 'result' && !result)}
          onClick={() => run(() => api.changeStage(record.id, { status: stage, note: stageNote || null,
            ...(stage === 'result' ? { result, ...(result === 'approved' && resultDate ? { qualifiedUntil: resultDate } : {}) } : {}) }, options))}>{t('儲存階段')}</button>
        {!record.submittedAt && <small className="nb-muted">{t('草稿由使用者提交後才能更新階段')}</small>}
      </section>
      <section className="nb-card"><h3>{t('要求補交文件')}</h3>
        <div className="nb-check-grid">{requestKinds.map(([kind, label]) => <label key={kind}>
          <input type="checkbox" checked={wanted.includes(kind)} onChange={() => toggleKind(kind)} />{t(label)}</label>)}</div>
        <label className="nb-field">{t('補件備註')}<textarea value={requestNote} onChange={event => setRequestNote(event.target.value)} /></label>
        <button className="nb-primary" type="button" disabled={busy || !record.submittedAt || record.status === 'result' || record.status === 'cancelled' || !wanted.length}
          onClick={() => run(async () => { await api.requestDocuments(record.id, { kinds: wanted, note: requestNote }, options); setWanted([]); setRequestNote(''); })}>{t('發出補件要求')}</button>
        {!!record.pendingRequests?.length && <div className="nb-pending">{record.pendingRequests.map(item =>
          <p key={item.requestId}><strong>{item.requestId}</strong> · {item.kinds.map(kind => t(KIND_LABELS[kind] || '其他文件')).join(lang === 'zh' ? '、' : ', ')}</p>)}</div>}
      </section>
      <section className="nb-card"><h3>{t('通知使用者')}</h3>
        <label className="nb-field">{t('通知內容')}<textarea value={notice} onChange={event => setNotice(event.target.value)} /></label>
        <button className="nb-primary" type="button" disabled={busy || !record.submittedAt || !notice.trim()}
          onClick={() => run(async () => { await api.addNotice(record.id, { text: notice.trim() }, options); setNotice(''); })}>{t('儲存通知')}</button>
      </section>
      <section className="nb-card"><h3>{t('資格與續期核對')}</h3>
        <TriSelect t={t} label={t('免費代辦')} value={flags.freeService} onChange={value => updateFlag('freeService', value)} />
        <TriSelect t={t} label={t('續期窗口')} value={flags.renewalWindowOk} onChange={value => updateFlag('renewalWindowOk', value)} />
        <TriSelect t={t} label={t('續期電郵')} value={flags.renewalEmailOk} onChange={value => updateFlag('renewalEmailOk', value)} />
        <TriSelect t={t} label={t('去年資料一致')} value={flags.renewalDataSame} onChange={value => updateFlag('renewalDataSame', value)} />
        <label className="nb-field">{t('資格有效至')}<input type="date" value={flags.qualifiedUntil} onChange={event => updateFlag('qualifiedUntil', event.target.value)} /></label>
        <button className="nb-primary" type="button" disabled={busy || !record.submittedAt || !Object.keys(flagEdits).length}
          onClick={() => run(async () => {
            const body = Object.fromEntries(Object.entries(flagEdits).map(([key, value]) =>
              [key, key === 'qualifiedUntil' ? value || null : parseTri(value)]));
            await api.updateFlags(record.id, body, options);
            setFlagEdits({});
          })}>{t('儲存核對')}</button>
      </section>
    </div>}
    {preview && <FilePreview key={preview.cfid} document={preview} options={options} onClose={() => setPreview(null)} />}
  </div>;
}
