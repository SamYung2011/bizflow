import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../i18n.jsx';
import './image-viewer.css';

const fit = { scale: 1, x: 0, y: 0 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function constrain(scale, x, y, image) {
  const limitX = image.offsetWidth * (scale - 1) / 2;
  const limitY = image.offsetHeight * (scale - 1) / 2;
  return { scale, x: clamp(x, -limitX, limitX), y: clamp(y, -limitY, limitY) };
}

function ZoomSurface({ src, name, onClose, onError }) {
  const [view, setView] = useState(fit);
  const area = useRef(null), photo = useRef(null), drag = useRef(null);
  useEffect(() => {
    const stage = area.current;
    function wheel(event) {
      event.preventDefault();
      const bounds = stage.getBoundingClientRect();
      const x = event.clientX - bounds.left - bounds.width / 2;
      const y = event.clientY - bounds.top - bounds.height / 2;
      const image = photo.current;
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      setView(previous => {
        const scale = clamp(previous.scale * Math.exp(-event.deltaY * units * .002), 1, 8);
        const ratio = scale / previous.scale;
        // Keep the point under the pointer at the same viewport coordinates.
        return constrain(scale, x + (previous.x - x) * ratio, y + (previous.y - y) * ratio, image);
      });
    }
    stage.addEventListener('wheel', wheel, { passive: false });
    return () => stage.removeEventListener('wheel', wheel);
  }, []);

  return <div className="image-viewer-stage" ref={area} onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <img ref={photo} src={src} alt={name} draggable={false} onError={onError}
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, cursor: view.scale > 1 ? 'grab' : 'default' }}
      onDoubleClick={() => setView(fit)} onPointerDown={event => {
        if (view.scale <= 1 || event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }} onPointerMove={event => {
        const last = drag.current;
        if (last?.id !== event.pointerId) return;
        const dx = event.clientX - last.x, dy = event.clientY - last.y, image = event.currentTarget;
        last.x = event.clientX; last.y = event.clientY;
        setView(previous => constrain(previous.scale, previous.x + dx, previous.y + dy, image));
      }} onLostPointerCapture={() => { drag.current = null; }} />
    <output className="image-viewer-percent">{Math.round(view.scale * 100)}%</output>
  </div>;
}

export default function ImageViewer({ src, name, onClose, onPrevious, onNext, error, onError, onRetry }) {
  const { t } = useT();
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className="image-viewer" ref={dialog} aria-label={t('圖片預覽')}
    onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        (event.key === 'ArrowLeft' ? onPrevious : onNext)?.();
      }
    }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    {src && !error ? <ZoomSurface key={src} src={src} name={name} onClose={onClose} onError={onError} />
      : <div className="image-viewer-stage" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        {error ? <button onClick={onRetry}>{t('載入失敗，請重試')}</button> : <span role="status">{t('載入中…')}</span>}
      </div>}
    <button type="button" className="image-viewer-close" aria-label={t('關閉預覽')} onClick={onClose} autoFocus>×</button>
    {(onPrevious || onNext) && <>
      <button type="button" className="image-viewer-prev" aria-label={t('上一張圖片')} disabled={!onPrevious} onClick={onPrevious}>‹</button>
      <button type="button" className="image-viewer-next" aria-label={t('下一張圖片')} disabled={!onNext} onClick={onNext}>›</button>
    </>}
    <div className="image-viewer-caption">{name}</div>
  </dialog>;
}
