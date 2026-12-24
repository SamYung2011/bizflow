import React, { useState } from 'react';
import { useT } from '../../../i18n.jsx';

const DRIVER_COUNT = { '1': 0, '1+1': 1, '0+2': 2 };
const OWNER_FIELDS = [
  ['name', '姓名', 255], ['phoneCn', '內地電話', 50], ['idNo', '香港身份證號碼', 100],
  ['hrpNo', '回鄉證號碼', 100], ['phoneHk', '香港電話', 50], ['addressHk', '香港聯絡地址', 2000],
];

export const fieldLimit = key => OWNER_FIELDS.find(([name]) => name === key)[2];
export const initialDrivers = saved => [0, 1].map(i => ({ name: '', phoneHk: '', addressHk: '', ...saved[i] }));

function driverData({ name, phoneHk, addressHk }, saved) {
  const sameName = saved?.name.trim() === name.trim();
  return { role: 'driver', name: name.trim(), phoneHk, addressHk,
    ...(saved?.id ? { id: saved.id } : {}), ...(sameName && saved.idNo ? { idNo: saved.idNo } : {}) };
}

export const driverBody = (driverMode, drivers, saved) =>
  ({ driverMode, persons: drivers.slice(0, DRIVER_COUNT[driverMode]).map((person, i) => driverData(person, saved[i])) });

export function DriverFields({ driverMode, drivers, saved, onMode, onDrivers }) {
  const { t } = useT();
  const persons = drivers.slice(0, DRIVER_COUNT[driverMode]);
  const changed = saved.some((driver, i) => driver.name.trim() !== persons[i]?.name.trim());
  const edit = (index, key, value) => onDrivers(drivers.map((row, i) => i === index ? { ...row, [key]: value } : row));
  return <>
    <label className="nb-field">{t('司機模式')}<select aria-label={t('司機模式')} value={driverMode} onChange={event => onMode(event.target.value)}>
      <option value="1">{t('1 · 只限車主駕駛')}</option><option value="1+1">{t('1+1 · 車主及一名指定司機')}</option>
      <option value="0+2">{t('0+2 · 兩名指定司機，車主不駕駛')}</option></select></label>
    {persons.map((person, index) => <div className="assist-grid assist-driver" key={index}>
      <label className="nb-field">{t('指定司機 {number}', { number: index+1 })}
        <input required pattern=".*\S.*" maxLength={255} value={person.name} onChange={event => edit(index, 'name', event.target.value)} /></label>
      <label className="nb-field">{t('司機香港電話')}
        <input type="tel" maxLength={50} value={person.phoneHk} onChange={event => edit(index, 'phoneHk', event.target.value)} /></label>
      <label className="nb-field">{t('司機香港住址')}
        <input maxLength={2000} value={person.addressHk} onChange={event => edit(index, 'addressHk', event.target.value)} /></label>
    </div>)}
    {changed && <p className="nb-alert" role="alert">{t('更改姓名或移除司機會移除該司機已上傳的文件。請核對電話及住址。')}</p>}
  </>;
}

export default function AssistForm({ record, cars, busy, onSave }) {
  const { t } = useT();
  const [applicant, setApplicant] = useState({ name: '', idNo: '', hrpNo: '', phoneHk: '', addressHk: '', phoneCn: '', ...record.applicant });
  const [vehicle, setVehicle] = useState({ carId: null, plateNo: '', color: '', brand: '', model: '', ...record.vehicle });
  const [driverMode, setDriverMode] = useState(record.driverMode || '1+1');
  const saved = record.persons || [];
  const [drivers, setDrivers] = useState(() => initialDrivers(saved));
  return <form onSubmit={event => {
    event.preventDefault();
    onSave({ applicant, vehicle, ...driverBody(driverMode, drivers, saved) });
  }}>
    <fieldset className="assist-fields" disabled={busy}>
      <section className="nb-card"><h3>{t('車主')}</h3><div className="assist-grid">
        {OWNER_FIELDS.map(([key,label,limit]) => <label className="nb-field" key={key}>
          {t(label)}<input value={applicant[key] || ''} maxLength={limit} onChange={event => setApplicant({ ...applicant, [key]: event.target.value })} /></label>)}
      </div></section>
      <section className="nb-card"><h3>{t('申請車輛')}</h3><div className="assist-grid">
        <label className="nb-field">{t('使用者名下車輛')}<select aria-label={t('使用者名下車輛')} value={vehicle.carId || ''} onChange={event => {
          const car = cars.find(row => row.id === Number(event.target.value));
          setVehicle(current => ({ ...current, carId: car?.id || null, plateNo: car?.plate || '', brand: car?.brand || '', model: car?.series || '' }));
        }}><option value="">{t('請選擇')}</option>{cars.map(car => <option key={car.id} value={car.id}>{[car.plate,car.brand,car.series].filter(Boolean).join(' · ')}</option>)}</select></label>
        <label className="nb-field">{t('車牌')}<input required pattern=".*\S.*" maxLength={255} value={vehicle.plateNo || ''} onChange={event => setVehicle({ ...vehicle, plateNo: event.target.value })} /></label>
        <label className="nb-field">{t('車輛顏色')}<input value={vehicle.color || ''} maxLength={100} onChange={event => setVehicle({ ...vehicle, color: event.target.value })} /></label>
      </div>{!cars.length && <p>{t('此使用者尚未新增車輛')}</p>}</section>
      <section className="nb-card"><h3>{t('指定司機配置')}</h3>
        <DriverFields driverMode={driverMode} drivers={drivers} saved={saved} onMode={setDriverMode} onDrivers={setDrivers} />
      </section>
      <button className="nb-primary" type="submit">{t('儲存並上傳文件')}</button>
    </fieldset>
  </form>;
}
