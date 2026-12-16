import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../../frontend/calendar-days.js';

const {today, info} = globalThis.XhyCalendarDays;

test('Beijing midnight changes the day even if the browser uses a different zone', () => {
  assert.equal(today(new Date('2026-12-18T15:59:59.999Z')), '2026-12-18');
  assert.equal(today(new Date('2026-12-18T16:00:00.000Z')), '2026-12-19');
  assert.equal(today(new Date('2026-12-31T08:00:00-08:00')), '2027-01-01');
  assert.deepEqual(info('2026-12-17'), {weekday: 4, lunar: '初九', lunarFull: '十一月初九', festivals: [], rest: '', saturday: false});
  for (const date of ['1900-12-31', '2026-02-29', '2026-03-00', '2026-3-4', '2100-01-01', '']) {
    assert.throws(() => info(date), RangeError);
  }
});

test('Chinese festivals include short and long New Year’s Eve and do not recur in leap months', () => {
  assert.equal(info('2024-02-09').lunarFull, '腊月三十');
  assert.equal(info('2026-02-16').lunarFull, '腊月廿九');
  assert.equal(info('2025-07-25').lunar, '闰六月');
  assert.equal(info('2033-12-22').lunarFull, '闰十一月初一');
  assert.equal(info('2028-06-27').lunarFull, '闰五月初五');
  assert.ok(!info('2028-06-27').festivals.includes('端午节'));
  for (const [date, name] of Object.entries({
    '2024-02-09': '除夕', '2026-02-16': '除夕', '2026-02-17': '春节', '2026-03-03': '元宵节',
    '2026-06-19': '端午节', '2026-09-25': '中秋节', '2027-02-05': '除夕', '2027-02-06': '春节',
    '2027-06-09': '端午节', '2027-09-15': '中秋节',
  })) assert.ok(info(date).festivals.includes(name), date);
});

test('solar terms, fixed holidays and weekday-based holidays can coincide', () => {
  const expected = '小寒 大寒 立春 雨水 惊蛰 春分 清明节 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至'.split(' ');
  const dates = [5,20,4,18,5,20,5,20,5,21,5,21,7,23,7,23,7,23,8,23,7,22,7,22];
  for (const [i, d] of dates.entries()) {
    const date = new Date(Date.UTC(2026, Math.floor(i / 2), d)).toISOString().slice(0, 10);
    assert.ok(info(date).festivals.includes(expected[i]), date);
  }
  assert.deepEqual(info('2026-06-21').festivals, ['父亲节', '夏至']);
  assert.ok(info('2026-05-10').festivals.includes('母亲节'));
  assert.ok(info('2026-12-25').festivals.includes('圣诞节'));
  assert.ok(info('2026-12-13').festivals.includes('国家公祭日'));
  assert.deepEqual(info('2020-10-01').festivals, ['中秋节', '国庆节']);
});

test('Saturday is independent of official leave, special workdays and holidays', () => {
  assert.equal(info('2025-02-04').rest, '休');
  assert.equal(info('2025-02-08').rest, '班');
  assert.equal(info('2026-10-10').rest, '班');
  assert.equal(info('2026-10-10').saturday, true);
  assert.equal(info('2026-12-19').saturday, true);
  assert.equal(info('2026-12-20').saturday, false);
  assert.equal(info('2027-01-31').rest, '班');
  assert.equal(info('2027-02-06').saturday, true);
  assert.equal(info('2027-02-06').rest, '休');
  assert.equal(info('2027-02-14').rest, '班');
  assert.equal(info('2028-01-01').rest, '');
});

test('every civil day 1901–2099 resolves and each year has one Chinese New Year immediately after its eve', () => {
  const years = new Set();
  let previous;
  for (let t = Date.UTC(1901, 0, 1); t < Date.UTC(2100, 0, 1); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const data = info(date);
    assert.match(data.lunarFull, /^闰?[正一二三四五六七八九十腊]+月.{2}$/u);
    assert.equal(data.festivals.includes('春节'), previous?.festivals.includes('除夕') ?? false, date);
    if (data.festivals.includes('春节')) {
      assert.equal(years.size, Number(date.slice(0,4)) - 1901);
      years.add(date.slice(0,4));
    }
    previous = data;
  }
  assert.equal(years.size, 199);
});
