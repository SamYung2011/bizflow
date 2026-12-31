import { readableSupportText } from './chargeReport.js';
import React from 'react';
import AssistUserSearch from '../northbound/AssistUserSearch.jsx';
import { useT } from '../../../i18n.jsx';
import { SUPPORT_CATEGORIES, conversationSource, conversationState, systemMessageKey } from '../../../lib/supportConfig.js';
import SupportIcon from './SupportIcon.jsx';
import SupportSkeleton from './SupportSkeleton.jsx';
import { customerDisplayName, formatTime } from './format.js';

export default function ConversationList({ query, selectedId, onSelect, filters, setFilters, options, onProfile }) {
  const { t, lang } = useT();
  const loaded = query.data?.pages.flat() || [];
  const rows = filters.state === 'active' && !filters.category
    ? loaded.filter(item => conversationState(item) === 'active') : loaded;
  const count = query.data?.total ?? rows.length;
  return <aside className="support-list" aria-label={t('客服會話')}>
    <div className="support-list-heading"><div className="support-brand-icon"><SupportIcon name="chat" size={23} /></div>
      <div><h1>{t('APP 客服')}</h1><span>{t('Honnmono 使用者服務')}</span></div>
    </div>
    <AssistUserSearch compact options={options} value={filters.search}
      onSearch={search => setFilters(current => ({ ...current, search }))} onSelect={user => onProfile(user.id)} />
    <div className="support-tabs" role="tablist" aria-label={t('會話狀態')}>
      {[['waiting', '待回覆'], ['active', '處理中'], ['closed', '已結束']].map(([value, label]) =>
        <button type="button" key={value} role="tab" aria-selected={filters.state === value}
          onClick={() => setFilters(current => ({ ...current, state: value }))}>{t(label)}</button>)}
    </div>
    <div className="support-list-filter"><select value={filters.category} aria-label={t('按類型篩選')}
      onChange={event => setFilters(current => ({ ...current, category: event.target.value }))}>
      <option value="">{t('全部類型')}</option>{SUPPORT_CATEGORIES.map(category => <option key={category} value={category}>{t(category)}</option>)}
    </select><span>{t('{count} 條會話', { count })}</span></div>
    <div className="support-list-scroll">
      {query.isPending ? <SupportSkeleton list /> : rows.map(item => <button type="button" className={`support-conversation ${selectedId === item.id ? 'is-selected' : ''}`}
        key={item.id} onClick={() => onSelect(item.id)} aria-current={selectedId === item.id ? 'true' : undefined}>
        <span className={`support-avatar tone-${item.id % 5}`}>{item.userNickname?.slice(0, 1).toUpperCase()}</span>
        <span className="support-conversation-copy"><span className="support-conversation-title"><strong title={customerDisplayName(item)}>{customerDisplayName(item)}</strong>
          {item.category && <span className="support-category">{t(item.category)}</span>}
          {item.source === 'feedback' && <span className="support-category">{t('意見反饋')}</span>}
          {item.source === 'northbound' && <span className="support-category">{t('港車北上')}</span>}
          {item.source === 'insurance' && <span className="support-category">{t('車保')}</span>}
          {item.source === 'promo' && <span className="support-category">{t('優惠')}</span>}</span>
          {!!item.staffNote?.text?.trim() && item.userNickname && <span className="support-original-name" title={item.userNickname}>{t('APP 暱稱：{name}', { name: item.userNickname })}</span>}
          <span className="support-preview">{item.lastMessageType === 'voice' ? t('語音訊息') : item.lastMessagePreview === '[attachment]' ? t('附件') : item.lastSenderRole === 'system' ? t(systemMessageKey(item.lastMessagePreview)) : readableSupportText(item.lastMessagePreview, t)}</span>
          <span className="support-conversation-source">{t(conversationSource(item.source))}
            {item.assigneeEmail && <span> · {t('已認領')}</span>}</span>
        </span>
        <span className="support-conversation-meta"><time>{formatTime(item.lastMessageAt, lang)}</time>
          {item.unreadCount > 0 && <span className="support-unread" aria-label={t('{count} 條未讀', { count: item.unreadCount })}>{item.unreadCount}</span>}</span>
      </button>)}
      {query.isError && <div className="support-error" role="alert">{t('載入失敗，請重試')} <button onClick={() => query.refetch()}>{t('重試')}</button></div>}
      {!query.isPending && !query.isError && !rows.length && <div className="support-empty-list">{t('沒有符合條件的會話')}</div>}
      {query.hasNextPage && <button className="support-load-more" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{t('載入更多會話')}</button>}
    </div>
    <div className="support-list-footer"><span className="support-online-dot" />{t('訊息自動更新')}</div>
  </aside>;
}
