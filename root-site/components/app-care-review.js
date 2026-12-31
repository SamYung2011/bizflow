import { loadCareReviews, reviewCare } from "../data/live-app-care.js";

const dictionary = {
  title: ["App 免費延保待確認","App extended warranties to review","Extensions de garantie à vérifier"],
  instruction: ["核實港車北上到期日請到「APP 北上」頁查看該客戶的已批准申請。","Check the approved application on the App Northbound page for the permit expiry.","Vérifiez la date du permis dans la demande approuvée sur la page App Nord."],
  loading: ["正在讀取…","Loading…","Chargement…"],
  empty: ["暫無待確認的延保申請","No extensions pending review","Aucune extension à vérifier"],
  noJoined: ["暫無已加入的產品","No products enrolled","Aucun produit inscrit"],
  refresh: ["重新整理","Refresh","Actualiser"],
  joined: ["全部已加入","All joined products","Tous les produits inscrits"],
  join: ["確認加入","Confirm enrolment","Confirmer l’inscription"],
  period: ["確認保障期","Confirm coverage period","Confirmer la période"],
  help: ["暫不確認","Defer confirmation","Différer la confirmation"],
  first: ["首次","First extension","Première prolongation"], annual: ["年度","Annual","Annuelle"], reactivation: ["重新啟用","Reactivation","Réactivation"],
  kind: ["保障類型","Coverage type","Type de garantie"], start: ["起日","Start date","Début"], end: ["止日","End date","Fin"],
  verified: ["核實的港車北上到期日","Verified permit expiry","Échéance du permis vérifiée"],
  evidence: ["證據（北上單號或說明）","Evidence (case number or note)","Justificatif (dossier ou note)"],
  fee: ["收費或豁免","Fee or waiver","Frais ou dispense"], note: ["備註","Note","Note"],
  account: ["App 帳戶電話","App phone","Téléphone du compte"], order: ["訂單號碼","Order number","Commande"],
  purchase: ["購買日期","Purchase date","Date d’achat"], base: ["基本保養至","Basic warranty until","Fin de la garantie initiale"],
  proposed: ["客戶填報到期日","Reported permit expiry","Échéance déclarée"], staff: ["確認人","Confirmed by","Confirmé par"],
  not_eligible: ["不合資格","Not eligible","Non admissible"], registration_pending: ["產品未核實","Product not verified","Produit non vérifié"],
  quota: ["名額已滿","Quota is full","Quota atteint"], no_tail: ["北上到期日不晚於基本保養到期日","Permit ends on or before basic warranty","Le permis expire avant ou à la fin de la garantie"],
  base_expired: ["基本保養已過期","Basic warranty expired","Garantie initiale expirée"], overlap: ["與已確認期間重疊","Overlaps confirmed coverage","Chevauchement avec une période confirmée"],
  too_long: ["超過一年","Period exceeds one year","Période supérieure à un an"], fee_note_required: ["請填收費或豁免","Enter a fee or waiver","Précisez les frais ou la dispense"],
  evidence_required: ["請填北上單號或說明","Enter a case number or note","Indiquez le dossier ou une note"], invalid_date: ["請核對日期","Check the dates","Vérifiez les dates"],
  not_joined: ["未確認加入","Enrolment not confirmed","Inscription non confirmée"], error: ["無法載入或儲存，請重試","Could not load or save. Try again.","Échec du chargement ou de l’enregistrement. Réessayez."],
};
function element(tag, text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
}

class AppCareReview extends HTMLElement {
  joined = false;
  version = 0;
  t(key) { return (dictionary[key] || dictionary.error)[({en:1,fr:2})[this.getAttribute("lang")] || 0]; }
  connectedCallback() { this.refresh(); }
  async refresh() {
    const version = ++this.version;
    const section = element("section"), head = element("div");
    head.className = "orders-card-head";
    const title = element("h2", this.t("title"));
    const status = element("span", this.t("loading"));
    status.setAttribute("role", "status");
    const refresh = element("button", this.t("refresh"));
    refresh.type = "button";
    refresh.disabled = true;
    refresh.onclick = () => this.refresh();
    head.append(title, status, refresh);
    section.append(head);
    this.replaceChildren(section);
    try {
      const rows = await loadCareReviews(this.joined, this.client);
      if (version !== this.version || !this.isConnected) return;
      const toggle = element("input"); toggle.type = "checkbox"; toggle.checked = this.joined;
      toggle.onchange = () => { this.joined = toggle.checked; this.refresh(); };
      const label = element("label"); label.append(toggle, this.t("joined"));
      title.textContent += ` (${rows.length})`;
      status.textContent = rows.length ? "" : this.t(this.joined ? "noJoined" : "empty");
      section.append(element("p",this.t("instruction")), label, ...rows.map(r => this.form(r)));
    } catch {
      status.setAttribute("role", "alert");
      status.textContent = this.t("error");
    } finally {
      refresh.disabled = false;
    }
  }
  form(row) {
    const group = element("fieldset"), controls = {};
    group.append(element("legend",row.name));
    for (const [label,value] of [["account",row.phone],["order",row.orderRef],["purchase",row.purchaseDate],
      ["base",row.care.baseEndsOn],["proposed",row.care.northboundUntil]]) {
      group.append(element("div",this.t(label)+" · "+(value || "—")));
    }
    for(const p of row.periods) group.append(element("div",[this.t(p.kind),p.starts_on,p.ends_on,p.evidence,this.t("staff"),p.confirmed_by].join(" · ")));
    const input = (name, type) => {
      const label=element("label",this.t(name)+" "), field=element(type==="select"?"select":"input");
      if (type!=="select") field.type=type;
      field.name=name;label.append(field);group.append(label);controls[name]=field;return field;
    };
    const kind=input("kind","select");
    for(const value of ["first","annual","reactivation"]){const option=element("option",this.t(value));option.value=value;kind.append(option);}
    input("verified","date").value=row.care.northboundUntil || "";
    input("start","date");input("end","date");input("evidence","text");input("fee","text");input("note","text");
    const update=()=>{
      const first=kind.value==="first";
      controls.start.disabled=first;
      controls.end.disabled=first;
      if(first) controls.end.value=controls.verified.value;
      controls.fee.disabled=kind.value!=="reactivation";
    };
    controls.verified.oninput=update;
    kind.onchange=update;
    update();
    const message=element("p");message.setAttribute("role","alert");
    for(const action of ["join","period","help"]){
      const button=element("button",this.t(action));button.type="button";button.className="orders-secondary";
      button.onclick=async()=>{
        if(group.disabled)return;
        group.disabled=true;
        const value=(name)=>action==="period"&&!controls[name].disabled ? controls[name].value || null : null;
        try {
          const result=await reviewCare({p_enrollment_id:row.id,p_action:action,p_kind:value("kind"),p_starts_on:value("start"),p_ends_on:value("end"),
            p_northbound_until:value("verified"),p_evidence:value("evidence"),p_fee_note:value("fee"),p_note:controls.note.value || null},this.client);
          if(result.error)message.textContent=this.t(result.error);else await this.refresh();
        }catch{message.textContent=this.t("error");}finally{group.disabled=false;}
      };group.append(button);
    }
    group.append(message);return group;
  }
}
if(!customElements.get("app-care-review")) customElements.define("app-care-review",AppCareReview);
