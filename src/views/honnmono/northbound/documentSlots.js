import { KINDS, KIND_LABELS, SIDE_LABELS } from './labels.js';

export function uploadSlots(record, pending) {
  const draft = record.status === 'draft';
  const requested = pending?.kinds || [];
  if (record.formVersion !== 2) {
    return KINDS.filter(([kind]) => draft || requested.includes(kind)).map(([kind]) => ({ kind }));
  }
  const slots = record.documentRequirements || [];
  if (draft) return slots;
  const matching = slots.filter(slot => requested.includes(slot.kind) ||
    (requested.includes('driver_doc') && slot.personId != null));
  if (requested.includes('other') && !matching.some(slot => slot.kind === 'other')) {
    matching.push({ kind: 'other', personId: null, side: '' });
  }
  return matching.map(slot => ({ ...slot, required: slot.required || requested.includes(slot.kind) }));
}

export function slotKey({ kind, personId, side }) {
  return [kind, personId ?? '', side || ''].join('/');
}

export function personLabel(record, id, t) {
  if (id == null) return [t('車主'), record.applicant?.name].filter(Boolean).join(' · ');
  const index = record.persons?.findIndex(person => person.id === id) ?? -1;
  const person = record.persons?.[index];
  const label = t('指定司機 {number}', { number: person ? index + 1 : `#${id}` });
  return [label, person?.name].filter(Boolean).join(' · ');
}

export function slotLabel(slot, t) {
  if (slot.kind === 'vehicle_license' && !slot.side) return t('車輛牌簿正面');
  if (slot.kind === 'inspection_cert') return t('香港驗車紙');
  const label = t(KIND_LABELS[slot.kind] || '其他文件');
  return slot.side ? `${label} · ${t(SIDE_LABELS[slot.side] || slot.side)}` : label;
}

export function documentLabel(record, slot, t) {
  if (record?.formVersion !== 2) return t(KIND_LABELS[slot.kind] || '其他文件');
  if (!slot.side && ['cn_driving_license', 'hrp', 'id_card', 'driver_doc'].includes(slot.kind)) {
    return `${t('未分格的舊文件')} · ${t(KIND_LABELS[slot.kind])}`;
  }
  return `${personLabel(record, slot.personId, t)} · ${slotLabel(slot, t)}`;
}
