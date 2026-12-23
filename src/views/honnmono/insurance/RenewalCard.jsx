import React, { useState } from 'react';
import { useT } from '../../../i18n.jsx';

const links = [['url', '主按鈕連結'], ['termsUrl', '條款連結'], ['privacyUrl', '私隱連結'], ['contactUrl', '查詢進度連結']];
const main = [['name', '名稱'], ['tag', '標籤'], ['title', '標題'], ['button', '按鈕文字'], ['tip', '提示']];
const extra = [
  ['codeLabel', '優惠碼標籤'], ['copied', '複製成功提示'], ['flowLabel', '流程按鈕文字'], ['flowTitle', '流程標題'],
  ['intro', '流程簡介'], ['provider', '服務提供者'], ['licenseLabel', '牌照標籤'], ['terms', '條款文字'],
  ['privacy', '私隱文字'], ['contact', '查詢進度文字'],
];

function Field({ label, value, placeholder, onChange, multiline }) {
  const Control = multiline ? 'textarea' : 'input';
  return <label className="nb-field">{label}
    <Control value={value ?? ''} placeholder={placeholder} onChange={event => onChange(event.target.value)} />
  </label>;
}

function Steps({ steps, fallback = [], onChange }) {
  const { t } = useT();
  const rows = steps ?? fallback.map(() => ['', '']);
  return <div className="renewal-steps">
    <div className="renewal-row"><strong>{t('步驟')}</strong>
      <button type="button" className="support-button" onClick={() => onChange([...rows, ['', '']])}>{t('加一步')}</button>
    </div>
    {rows.map((pair, i) => <div key={i} className="renewal-step">
      <span>{i + 1}</span>
      {pair.map((text, j) => <Field key={j} label={j ? t('說明') : t('標題')} value={text}
        placeholder={fallback[i]?.[j]} onChange={value => onChange(rows.map((row, index) =>
          index === i ? row.map((part, column) => column === j ? value : part) : row))} />)}
      <button type="button" className="support-button renewal-delete"
        onClick={() => onChange(rows.filter((_, index) => i !== index))}>{t('刪除')}</button>
    </div>)}
  </div>;
}

export default function RenewalCard({ partner, index, total, errors, onChange, onMove, onDelete }) {
  const { t, lang } = useT();
  const languages = [['zh-Hant', lang === 'zh' ? t('繁') : t('繁體')], ['zh-Hans', t('簡')], ['en', t('英')]];
  const [language, setLanguage] = useState('zh-Hant');
  const words = partner[language] ?? {};
  const fallback = language === 'zh-Hant' ? {} : partner['zh-Hant'];
  const set = (field, value) => onChange({ ...partner, [field]: value });
  const setWord = (field, value) => set(language, { ...words, [field]: value });
  const localized = ([field, label]) => <Field key={field} label={t(label)} value={words[field]}
    placeholder={fallback[field]} onChange={value => setWord(field, value)} multiline={field === 'tip' || field === 'intro'} />;

  return <section className="nb-card renewal-card">
    <div className="renewal-row renewal-heading">
      <h3>{partner['zh-Hant'].name || t('新合作方')}</h3>
      <label className="renewal-toggle"><input type="checkbox" role="switch" checked={partner.enabled}
        onChange={event => set('enabled', event.target.checked)} />{t('顯示')}</label>
      <button type="button" className="support-button" disabled={index === 0} onClick={() => onMove(-1)}>{t('上移')}</button>
      <button type="button" className="support-button" disabled={index === total - 1} onClick={() => onMove(1)}>{t('下移')}</button>
      <button type="button" className="support-button renewal-delete" onClick={onDelete}>{t('刪除')}</button>
    </div>
    <div className="renewal-grid renewal-style">
      <label className="nb-field">{t('樣式')}<select value={partner.theme} onChange={e => set('theme', e.target.value)}>
        <option value="photo">{t('汽車圖片')}</option><option value="dark">{t('深色')}</option>
        <option value="light">{t('淺色')}</option>
      </select></label>
      <label className="nb-field">{t('標誌')}<select value={partner.logo ?? ''} onChange={e => set('logo', e.target.value || undefined)}>
        <option value="">{t('顯示名稱')}</option><option value="gogox">{t('GoGoX')}</option>
      </select></label>
      <Field label={t('優惠碼')} value={partner.promoCode} onChange={value => set('promoCode', value)} />
      <Field label={t('牌照編號')} value={partner.license} onChange={value => set('license', value)} />
    </div>
    <div className="renewal-grid">
      {links.map(([field, label]) => <Field key={field} label={t(label)} value={partner[field]}
        onChange={value => set(field, value)} />)}
    </div>
    <div className="renewal-languages">
      {languages.map(([code, label]) => <button key={code} type="button"
        aria-pressed={language === code} onClick={() => setLanguage(code)}>{label}</button>)}
    </div>
    <div className="renewal-grid">{main.map(localized)}</div>
    <Steps steps={words.steps} fallback={fallback.steps} onChange={value => setWord('steps', value)} />
    <details><summary>{t('其他文字')}</summary><div className="renewal-grid">{extra.map(localized)}</div></details>
    {errors?.length > 0 && <div role="alert" className="renewal-message">
      {errors.map((message, i) => <div key={i}>{message}</div>)}</div>}
  </section>;
}
