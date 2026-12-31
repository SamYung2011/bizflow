import React, { useMemo, useState } from 'react';
import { useT } from '../../i18n.jsx';
import { conversationState, SUPPORT_LIMITS } from '../../lib/supportConfig.js';
import { useSupportList, useSupportThread, useSupportStaff } from './support/useSupportData.js';
import ConversationList from './support/ConversationList.jsx';
import ConversationHeader from './support/ConversationHeader.jsx';
import MessageThread from './support/MessageThread.jsx';
import CustomerDrawer from './support/CustomerDrawer.jsx';
import { useConversationDraft } from './support/useConversationDraft.js';
import Composer from './support/Composer.jsx';
import SupportIcon from './support/SupportIcon.jsx';
import SupportSkeleton from './support/SupportSkeleton.jsx';
import './support/support.css';

function Workspace({ session, employees, embedded }) {
  const { t } = useT();
  const [selection, setSelection] = useState(null);
  const [profileUserId, setProfileUserId] = useState(null);
  const [filters, setFilters] = useState({ state: 'waiting', category: '', search: '' });
  const options = useMemo(() => ({ accessToken: session.access_token, operatorEmail: session.user.email }), [session.access_token, session.user.email]);
  const directory = useSupportStaff(options, embedded);
  const staff = embedded ? directory.data || employees : employees;
  const list = useSupportList(options, filters);
  const selectedId = selection?.id;
  const recipient = selectedId ? null : selection;
  const key = recipient ? `user-${recipient.userId}` : selectedId;
  const draft = useConversationDraft(key);
  const data = useSupportThread(selectedId, options, recipient && {
    userId: recipient.userId,
    onSent(id) {
      draft.moveTo(id);
      setSelection(current => current?.userId === recipient.userId ? { id } : current);
    },
  });
  const conversation = recipient || data.detail.data;
  function selectConversation(id) {
    setSelection(id ? { id } : null);
    setProfileUserId(null);
  }
  function messageCustomer({ basic, staffNote, conversations }) {
    const open = conversations.find(row => row.status === 'open' && row.userId === basic.id);
    setFilters(current => ({ ...current, state: open ? conversationState(open) : 'active',
      category: current.category === open?.category ? current.category : '' }));
    setSelection(open ? { id: open.id } : {
      userId: basic.id, userNickname: basic.nickname, userEmail: basic.email,
      userPhone: basic.phone || basic.phoneHk || basic.phoneCn, staffNote, source: 'staff',
    });
    setProfileUserId(null);
  }
  return <div className={`support-workspace ${selection ? 'has-conversation' : ''}`}>
    <ConversationList query={list} filters={filters} setFilters={setFilters} selectedId={selectedId} onSelect={selectConversation} options={options} onProfile={setProfileUserId} />
    <section className="support-main" aria-label={t('客服工作台')}>
      {!selection ? <div className="support-welcome"><div className="support-welcome-icon"><SupportIcon name="chat" size={38} /></div>
        <span className="support-eyebrow">{t('Honnmono 使用者服務')}</span><h2>{t('每一個問題，都有回應')}</h2><p>{t('選擇左側會話，開始協助使用者。')}</p>
        <div className="support-welcome-note"><span className="support-online-dot" />{t('所有對話與附件集中在此')}</div>
      </div> : selectedId && data.detail.isPending ? <SupportSkeleton /> : selectedId && data.detail.isError ? <div className="support-error" role="alert">
        {t('載入失敗，請重試')} <button onClick={() => data.detail.refetch()}>{t('重試')}</button><button onClick={() => selectConversation(null)}>{t('返回會話列表')}</button>
      </div> : <>
        <ConversationHeader key={key} conversation={conversation} employees={staff} onProfile={() => setProfileUserId(conversation.userId)} onChange={data.change} onBack={() => selectConversation(null)} />
        <Composer draft={draft} key={`composer-${key}`} closed={conversation.status === 'closed'} limits={conversation.limits || SUPPORT_LIMITS} onSend={data.send}>
          <MessageThread conversation={conversation} data={data} employees={staff} options={options} />
        </Composer>
      </>}
    </section>
    {profileUserId && <CustomerDrawer key={profileUserId} userId={profileUserId} options={options} employees={staff}
      onClose={() => setProfileUserId(null)} onSelect={selectConversation} onMessage={messageCustomer} />}
  </div>;
}

export default function AppSupport({ session, employees = [], embedded = false }) {
  const { t } = useT();
  if (!session?.access_token || !session?.user?.email) return <div role="alert">{t('請先登入客服工作台')}</div>;
  return <div className={`support-container${embedded ? ' support-embedded' : ''}`}><Workspace key={session.user.id || session.user.email} session={session} employees={employees} embedded={embedded} /></div>;
}
