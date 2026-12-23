import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useT } from '../../../i18n.jsx';
import { formatFeedbackTime } from '../../../lib/honnmonoAdmin.js';
import { getHkRenewal, saveHkRenewal } from '../../../lib/insuranceApi.js';
import { movePartner, newPartner, renewalErrors } from './renewalLogic.js';
import RenewalCard from './RenewalCard.jsx';

function editorState({ partners, ...meta }) {
  return { ...meta, cards: partners.map((partner, id) => ({ id, partner })), nextId: partners.length };
}

export default function RenewalDrawer({ open, options, onClose }) {
  const { t, lang } = useT();
  const client = useQueryClient(), dialog = useRef(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  const queryKey = ['appInsurance', options.operatorEmail, 'hkRenewal'];
  const query = useQuery({
    queryKey, queryFn: ({ signal }) => getHkRenewal({ ...options, signal }),
    enabled: open, retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });

  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => previous?.isConnected && previous.focus();
  }, []);

  // Keep the loaded revision with the draft, even if another view invalidates the cache.
  useEffect(() => {
    if (query.isSuccess && !query.isFetching) setDraft(current => current ?? editorState(query.data));
  }, [query.data, query.isSuccess, query.isFetching]);

  useEffect(() => {
    // Deleting a focused row can move focus to the document body.
    function keyDown(event) {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      if (event.key !== 'Tab') return;
      const nodes = [...dialog.current.querySelectorAll('button,a[href],input,select,textarea,summary')]
        .filter(node => !node.matches(':disabled') && node.getClientRects().length);
      if (!nodes.includes(document.activeElement) || document.activeElement === (event.shiftKey ? nodes[0] : nodes.at(-1))) {
        event.preventDefault();
        (event.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
      }
    }
    document.addEventListener('keydown', keyDown);
    return () => document.removeEventListener('keydown', keyDown);
  }, [onClose]);

  function reload() {
    setError(null);
    setSaved(false);
    setDraft(null);
    query.refetch();
  }

  function edit(cards, nextId = draft.nextId) {
    setDraft({ ...draft, cards, nextId });
    setSaved(false);
    if (!error?.conflict) setError(null);
  }

  function addPartner() {
    edit([...draft.cards, { id: draft.nextId, partner: newPartner() }], draft.nextId + 1);
    requestAnimationFrame(() => dialog.current?.querySelector('.renewal-card:last-of-type')
      ?.scrollIntoView({ block: 'start' }));
  }

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const body = { revision: draft.revision, partners: draft.cards.map(card => card.partner) };
      const result = await saveHkRenewal(body, options);
      client.setQueryData(queryKey, result);
      setDraft(editorState(result));
      setSaved(true);
    } catch (failure) {
      if (failure.status === 422 && Array.isArray(failure.detail)) {
        setError(renewalErrors(failure.detail));
        requestAnimationFrame(() => dialog.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' }));
      } else {
        setError({ conflict: failure.status === 409, failed: true });
      }
    } finally {
      setSaving(false);
    }
  }

  const readFailed = !draft && query.isError && !query.isFetching;
  const message = readFailed ? t('讀取失敗') : error?.conflict ? t('已有同事修改，請重新載入')
    : error?.failed ? t('儲存失敗，請重試') : error?.general?.join('；');
  return <div className="customer-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className="customer-drawer ins-renewal" role="dialog" aria-modal="true" aria-label={t('香港續保渠道')}
      tabIndex={-1} ref={dialog}>
      <header>
        <div><h2>{t('香港續保渠道')}</h2>
          {draft?.updatedAt && <span>{t('最後修改：{who} · {time}', {
            who: draft.updatedBy, time: formatFeedbackTime(draft.updatedAt, lang),
          })}</span>}</div>
        {draft && <a href={draft.pageUrl} target="_blank" rel="noopener noreferrer">{t('打開網頁')}</a>}
        <button type="button" className="support-button" onClick={onClose}>{t('關閉')}</button>
      </header>
      {message && <div className="renewal-message" role="alert"><span>{message}</span>
        {(readFailed || error?.conflict) && <button type="button" className="support-button"
          onClick={reload}>{t('重新載入')}</button>}</div>}
      {!draft && !readFailed && <p className="nb-loading">{t('載入中…')}</p>}
      {draft && <>
        <div className="customer-content">
          <fieldset disabled={saving}>
            {draft.cards.map(({ id, partner }, i, cards) => <RenewalCard key={id}
              partner={partner} index={i} total={cards.length} errors={error?.cards?.[i]}
              onChange={value => edit(cards.map(card => card.id === id ? { id, partner: value } : card))}
              onMove={offset => edit(movePartner(cards, i, offset))}
              onDelete={() => edit(cards.filter(card => card.id !== id))} />)}
            <button type="button" className="renewal-add" onClick={addPartner}>{t('新增合作方')}</button>
          </fieldset>
        </div>
        <footer>
          {saved && <span role="status">{t('已儲存')}</span>}
          <button type="button" className="nb-primary" disabled={saving || error?.conflict} onClick={save}>
            {saving ? t('儲存中…') : t('儲存')}</button>
        </footer>
      </>}
    </aside>
  </div>;
}
