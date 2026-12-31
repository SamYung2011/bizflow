import React, { useState } from 'react';
import { useT } from '../../../i18n.jsx';
import { SUPPORT_CATEGORIES, conversationSource, conversationState, staffName, supportCaseId } from '../../../lib/supportConfig.js';
import SupportIcon from './SupportIcon.jsx';
import { customerDisplayName, promoSummary } from './format.js';
import SupportText from './SupportText.jsx';

export default function ConversationHeader({ conversation, employees, onChange, onBack, onProfile }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const state = conversationState(conversation);
  const name = customerDisplayName(conversation);
  const hasNote = !!conversation.staffNote?.text?.trim();
  async function change(value) {
    setBusy(true); setError(false);
    try { await onChange(value); } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <header className="support-header">
    <div className="support-header-main">
      <button className="support-icon-button support-back" aria-label={t('返回會話列表')} onClick={onBack}><SupportIcon name="back" /></button>
      <button className="customer-avatar-button" onClick={onProfile} aria-label={t('客戶檔案')}><span className={`support-avatar tone-${(conversation.id || conversation.userId) % 5}`}>{conversation.userNickname?.slice(0, 1).toUpperCase()}</span></button>
      <div className="support-contact"><div><h2><button className="customer-name-button" onClick={onProfile} title={name}>{name}</button></h2>
        {conversation.source === 'feedback' && <span className="support-category">{t('意見反饋')}</span>}
        {conversation.source === 'northbound' && <span className="support-category">{t('港車北上')}</span>}
        {conversation.source === 'insurance' && <span className="support-category">{t('車保')}</span>}
        {conversation.source === 'promo' && <span className="support-category">{t('優惠')}</span>}
        {conversation.id && <span className={`support-status ${state}`}>
        <i />{t(state === 'closed' ? '已結束' : state === 'waiting' ? '待回覆' : '處理中')}</span>}</div>
        {hasNote && conversation.userNickname && <p className="support-original-name" title={conversation.userNickname}>{t('APP 暱稱：{name}', { name: conversation.userNickname })}</p>}
        <p>{conversation.userPhone || '—'}<span> · </span>{conversation.userEmail || '—'}</p></div>
      <div className="support-header-actions">
        {conversation.id && conversation.status !== 'closed' && <button className="support-button" disabled={busy} onClick={() => change('close')}>
          <SupportIcon name="check" size={16} />{t('結束會話')}</button>}
      </div>
    </div>
    {conversation.id && <div className="support-header-details"><span className="support-case-id">{supportCaseId(conversation.id)}</span><label>{t('問題類型')}
      <select value={conversation.category || ''} disabled={busy} aria-label={t('問題類型')}
        onChange={event => change({ category: event.target.value })}>
        <option value="">{t('未分類')}</option>
        {!SUPPORT_CATEGORIES.includes(conversation.category) && conversation.category && <option>{conversation.category}</option>}
        {SUPPORT_CATEGORIES.map(category => <option key={category} value={category}>{t(category)}</option>)}
      </select></label><span>{conversation.assigneeEmail
        ? t('負責人：{name}', { name: staffName(conversation.assigneeEmail, employees) }) : t('尚未認領')}</span>
      <span className="support-source-label">{t(conversationSource(conversation.source))}</span>
    </div>}
    {conversation.summary && <details className="support-summary" open><summary><span>{t('個案摘要')}</span><span>{t('AI 已整理')}</span></summary><SupportText text={conversation.source === 'promo' ? promoSummary(conversation.summary) : conversation.summary} /></details>}
    {error && <div className="support-error" role="alert">{t('操作失敗，請重試')}</div>}
  </header>;
}
