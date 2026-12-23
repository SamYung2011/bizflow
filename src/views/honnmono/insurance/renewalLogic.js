// Customer-facing defaults, independent of the employee's interface language.
const defaults = {
  'zh-Hant': {
    codeLabel: "優惠碼", copied: "已複製優惠碼", flowLabel: "了解續保流程",
    licenseLabel: "持牌保險經紀公司 · 牌照編號", terms: "服務條款", privacy: "私隱政策",
  },
  'zh-Hans': {
    codeLabel: "优惠码", copied: "已复制优惠码", flowLabel: "了解续保流程",
    licenseLabel: "持牌保险经纪公司 · 牌照编号", terms: "服务条款", privacy: "隐私政策",
  },
  en: {
    codeLabel: "Promo code", copied: "Promo code copied", flowLabel: "How to renew",
    licenseLabel: "Licensed insurance broker · Licence no.", terms: "Terms of service", privacy: "Privacy policy",
  },
};

export function newPartner() {
  return { enabled: false, theme: 'light', ...structuredClone(defaults) };
}

export function movePartner(cards, index, offset) {
  const next = cards.slice();
  const target = index + offset;
  if (target < 0 || target >= cards.length) return cards;
  [next[index], next[target]] = [cards[target], cards[index]];
  return next;
}

export function renewalErrors(detail) {
  const cards = {}, general = [];
  for (const { loc = [], msg } of detail) {
    const [, section, index, ...field] = loc;
    if (section === 'partners' && Number.isInteger(index)) {
      (cards[index] ??= []).push([field.join('.'), msg].filter(Boolean).join('：'));
    } else {
      general.push([loc.slice(1).join('.'), msg].filter(Boolean).join('：'));
    }
  }
  return { cards, general };
}
