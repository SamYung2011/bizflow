import React from 'react';
import { useT } from '../../../i18n.jsx';
import { staffName, systemMessageKey } from '../../../lib/supportConfig.js';
import { formatTime, fileSize } from './format.js';
import Attachment from './Attachment.jsx';
import SupportIcon from './SupportIcon.jsx';
import ChargeReportCard from './ChargeReportCard.jsx';
import SupportText from './SupportText.jsx';
import CustomerActionCard, { isCustomerAction } from './CustomerActionCard.jsx';

export default function MessageBubble({ message, employees, options, onImage }) {
  const { t, lang } = useT();
  const staff = message.senderRole === 'staff';
  if (message.senderRole === 'system' || message.msgType === 'system') return <div className="support-system">{t(systemMessageKey(message.content))}</div>;
  return <div className={`support-message-row ${staff ? 'is-staff' : ''}`} data-message-id={message.id}>
    <div className={`support-bubble ${message.senderRole === 'ai' ? 'is-ai' : ''} ${message.state === 'failed' ? 'is-failed' : ''}`}>
      {message.senderRole === 'ai' && message.msgType !== 'charge_report' && <span className="support-ai-name">{t('AI 助手')}</span>}
      {isCustomerAction(message) ? <CustomerActionCard action={message.supportAction} />
        : message.msgType === 'charge_report' && message.senderRole === 'ai' && message.chargeReport?.version === 1
        ? <ChargeReportCard report={message.chargeReport} />
        : message.msgType === 'order' ? <a className="support-order" href={`/bizflow/orders.html?q=${encodeURIComponent(systemMessageKey(message.content))}`} target="_blank" rel="noreferrer">
        <SupportIcon name="file" /><span><small>{t('關聯訂單')}</small><strong>{message.content} ↗</strong></span></a>
        : message.content && <SupportText text={message.content} />}
      {!!message.attachments?.length && !message.files && <div className={message.msgType === 'image' ? 'support-image-grid' : 'support-attachments'}>
        {message.attachments.map((attachment, index) => <Attachment key={attachment.cfid} attachment={attachment} type={message.msgType} options={options} onImage={() => onImage(index)} />)}
      </div>}
      {!!message.files?.length && <div className={message.msgType === 'image' ? 'support-image-grid' : 'support-attachments'}>
        {message.files.map((file, index) => {
          const failed = message.uploadStates?.[index] === 'failed';
          if (!file.type.startsWith('image/')) return <div className="support-file" key={index}><SupportIcon name="file" />
            <span>{file.name}<small>{fileSize(file.size)}</small></span>
            {failed && <button className="support-retry" onClick={() => message.retry(index)}>{t('上傳失敗')}</button>}</div>;
          return <div key={index} className="support-attachment image"><button
            onClick={() => failed ? message.retry(index) : onImage(index)}
            aria-label={failed ? t('重傳附件：{name}', { name: file.name }) : t('開啟圖片：{name}', { name: file.name })}>
            <img src={message.previewUrls[index]} alt={file.name} />
            {failed && <span className="support-upload-error">{t('上傳失敗')}</span>}
          </button></div>;
        })}
      </div>}
      <div className="support-message-meta"><time>{formatTime(message.createdAt, lang)}</time>
        {(message.state === 'sending' || message.uploadStates?.includes('uploading')) ? <><span className="support-spinner" />{t('傳送中')}</> : staff && !message.state ? <SupportIcon name="check" size={13} /> : null}</div>
    </div>
    {staff && <div className="support-staff-caption">{staffName(message.senderName, employees)}</div>}
    {message.state === 'failed' && <button className="support-retry" title={t('重試')} onClick={() => message.retry()}>{t('未送出')}</button>}
  </div>;
}
