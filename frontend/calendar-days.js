// Gregorian dates are Beijing civil days. All lookups also work offline in the login reminder.
(() => {
  'use strict';
  const dayMs = 86400000;
  const today = (now = new Date()) => new Date(Number(now) + 8 * 3600000).toISOString().slice(0, 10);

  // Mainland holiday notices, 国办发明电〔2024〕12号、〔2025〕7号、〔2026〕10号.
  // Only explicit days off and makeup days are marked. Never extrapolate future notices.
  const schedules = {
    2025: { off: [[101,101],[128,204],[404,406],[501,505],[531,602],[1001,1008]], work: [126,208,427,928,1011] },
    2026: { off: [[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]], work: [104,214,228,509,920,1010] },
    2027: { off: [[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]], work: [131,214,508,926,1009] },
  };
  const solarDays = {
    101: '元旦', 214: '情人节', 308: '妇女节', 312: '植树节', 401: '愚人节', 422: '世界地球日',
    423: '世界读书日', 501: '劳动节', 504: '青年节', 601: '儿童节', 701: '建党节', 801: '建军节',
    910: '教师节', 918: '九一八纪念日', 1001: '国庆节', 1031: '万圣夜', 1101: '万圣节',
    1213: '国家公祭日', 1224: '平安夜', 1225: '圣诞节', 1231: '跨年夜',
  };
  const lunarDays = {
    101: '春节', 115: '元宵节', 202: '龙抬头', 505: '端午节', 707: '七夕节',
    715: '中元节', 815: '中秋节', 909: '重阳节', 1208: '腊八节', 1223: '北方小年', 1224: '南方小年',
  };
  const lunarMonths = '正 二 三 四 五 六 七 八 九 十 十一 腊'.split(' ');
  const lunarDates = '初一 初二 初三 初四 初五 初六 初七 初八 初九 初十 十一 十二 十三 十四 十五 十六 十七 十八 十九 二十 廿一 廿二 廿三 廿四 廿五 廿六 廿七 廿八 廿九 三十'.split(' ');
  const terms = '小寒 大寒 立春 雨水 惊蛰 春分 清明节 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至'.split(' ');
  const termBase = [4,19,3,18,4,19,4,19,4,20,4,20,6,22,6,22,6,22,7,22,6,21,6,21];

  // One hex record per year. Computed offline at UTC+8 from new moons and 15° solar
  // longitude crossings (Astropy). Month 11 contains the winter solstice. In a 13-month
  // solstice interval the first month without a principal term is intercalary.
  // Midnight boundaries checked against https://www.hko.gov.hk/en/gts/time/conversion.htm
  // First 6 digits: New Year offset from Jan 21 | 13 month lengths (30=1) | leap month.
  // Next 12: one nibble per Gregorian month, two 2-bit offsets from termBase.
  const years = [
    '156d2895a59a599aa5', '3a7520a5a6aa9aaaa9', '24ea50a9aaaeaaaaaa', '1164a5aafaeeaeeaaa', '3464b0eaa59a599aa5', // 1900
    '1ca9b0a5a6aa9aaaa9', '095564a9aaaaaaaaaa', '2e56a0aafaeeaeeaaa', '18b590eaa59a599aa5', '037522a5a6aa9aaaa9', // 1905
    '287520a9aaaaaaaaaa', '13b256aafaeeaeeaaa', '38b250eaa59a599a95', '20a4b095a6aa9a9aa9', '0b4ab5a5a6aaaaaaaa', // 1910
    '30aad0aabaaeaaeaaa', '1c56a0aaa59a599695', '04b69295a69a9a9aa9', '2ada90a5a6aaaaaaa9', '17d927aabaaeaaeaaa', // 1915
    '3cd920aaa59a599695', '24d25095a59a9a9aa5', '0fa4d5a5a6aaaaaaa9', '34a560a9aaaeaaeaaa', '1e2b60aaa59a599695', // 1920
    '075b5495a59a9a9aa5', '2e6d40a5a6aa9aaaa9', '18ea90a9aaaeaaeaaa', '05e922aaa59a599555', '28e92095a59a599aa5', // 1925
    '12d266a5a6aa9aaaa9', '3652b0a9aaaeaaaaaa', '20a570aaa599599555', '0b2b6595a59a599aa5', '30b5a0a5a6aa9aaaa9', // 1930
    '1c6d40a9aaaaaaaaaa', '06ec93aaa599599555', '2a749095a59a599aa5', '156937a5a6aa9aaaa9', '3aa930a9aaaaaaaaaa', // 1935
    '2452b0aaa599599555', '0ca5b695a59a599aa5', '32aad0a5a6aa9aaaa9', '1e56a0a9aaaaaaaaaa', '09b554aaa559599555', // 1940
    '2eba4095a59a599695', '18b49095a6aa9a9aa9', '03a932a5a6aaaaaaaa', '28a950aa6559559555', '1152d755a59a599695', // 1945
    '36536095a59a9a9aa9', '20aad0a5a6aaaaaaaa', '0d5aa5aa6559559555', '305b2055a59a599695', '1ada5095a59a9a9aa5', // 1950
    '07d4a3a5a6aa9aaaa9', '2cd4a0aa5559559555', '14a95855a59a599695', '38a97095a59a599aa5', '245560a5a6aa9aaaa9', // 1955
    '0eab56a95559555555', '32ad5055a599599555', '1e6d2095a59a599aa5', '08ea54a5a6aa9aaaa9', '2eea50a95559555555', // 1960
    '1864a055a599599555', '00c97395a59a599aa5', '26a9b0a5a6aa9aaaa9', '1355a7a95555555555', '3656a055a599599555', // 1965
    '20b69095a59a599aa5', '0d7525a5a6aa9aaaa9', '32b520a95555555555', '1ab25055a559599555', '0564b495a59a599aa5', // 1970
    '2aa4b0a5a6aa9a9aa9', '154ab8a95155555555', '382ad055a559559555', '2256d095a59a5996a5', '0eb696a5a69a9a9aa9', // 1975
    '34da90a95155555555', '1ed92055a559559555', '09d25495a59a599695', '2ed25095a59a9a9aa9', '19a4daa55155455555', // 1980
    '3ca560556559559555', '262b6055a59a599695', '105b5695a59a5a9aa5', '366d50a55155455554', '20ea90555559555555', // 1985
    '0de92555a599599695', '32e92095a59a599aa5', '1cd260a55155455554', '04a563545559555555', '28a57055a599599555', // 1990
    '154d6895a59a599aa5', '3a35a0a55155455554', '226d50545555555555', '0f6c9555a599599555', '34749095a59a599aa5', // 1995
    '1e6930a55155455554', '0752b4545555555555', '2c52b055a599599555', '16a5b095a59a599aa5', '0355a2a55155455554', // 2000
    '2656a0545555555555', '11b55755a559559555', '38ba4095a59a599aa5', '22b490a55155454554', '0ba935545155555555', // 2005
    '30a95055a559559555', '1a52d095a59a5996a5', '04aad4a55145454554', '28ab50545155455555', '155aa955a559559555', // 2010
    '3a5d2095a59a599695', '24da50955045454554', '0fd4a6505155455555', '34d4a0556559559555', '1ec95055a599599695', // 2015
    '0952e4955045044554', '2c5560505155455554', '16ab50555559555555', '035b2255a599599695', '286d20955045044550', // 2020
    '10ea56505155455554', '367250545555555555', '2064b055a599599555', '0ac975955045044550', '2ecab0505155455554', // 2025
    '1a55a0545555555555', '04ad6355a599599555', '2ab690955045044550', '15752b505155455554', '3ab520545555555555', // 2030
    '24b25055a559559555', '0fa4b6955045044550', '32a4b0505155455554', '1c4ab0545555555555', '0655b555a559559555', // 2035
    '2c5ad0955045044550', '16b6a0505145454554', '03b522545155555555', '28d92055a559559555', '13d257955045044150', // 2040
    '36d250505045454554', '20a550545155455555', '0b4ad555a559559555', '304b60955044044140', '185b50405045044554', // 2045
    '04daa3505155455555', '2aec90555559555555', '17e928555044044140', '3ae920405045044554', '24d260505155455555', // 2050
    '0ea566555555555555', '32a570555044044140', '1c5560405045044550', '066d54505155455554', '2c7550555555555555', // 2055
    '187490555044044000', '00e933405045044550', '266930505155455554', '1152b7545555555555', '3652b0555044044000', // 2060
    '1ea5b0405045044550', '0b55a5505155455554', '3056a0545555555555', '1ab650555004004000', '0574a4405045044550', // 2065
    '2ab4a0505145454554', '15a958545555555555', '3aa950555004004000', '2252d0405045044150', '0caad6505145454554', // 2070
    '32ab50545155455555', '1e5aa0555004004000', '06ba54405045044150', '2cda50505045054554', '18d4a0545155455555', // 2075
    '03c953555004004000', '26c960405044044140', '1194e7505045044554', '365560505155455555', '20ab50550004000000', // 2080
    '0b5b25005044044140', '306d20405045044554', '1aea50505155455555', '06e4a4550000000000', '2868b0005044044140', // 2085
    '12c978405045044550', '384ab0505155455554', '2255b0550000000000', '0cad66005044044000', '32b6a0405045044550', // 2090
    '1e7520505155455554', '097254540000000000', '2cb450005044004000', '16a8b0405045044550', '0149b2505155455554', // 2095
  ];
  function lunarDate(year, time) {
    const record = parseInt(years[year - 1900].slice(0, 6), 16);
    let offset = (time - Date.UTC(year, 0, 21 + (record >> 17))) / dayMs;
    if (offset < 0) return lunarDate(year - 1, time);
    const extra = record & 15;
    const count = extra ? 13 : 12;
    for (let i = 0; i < count; i++) {
      const length = 29 + ((record >> (4 + i)) & 1);
      if (offset < length) {
        const leap = extra !== 0 && i === extra;
        const month = extra && i >= extra ? i : i + 1;
        const name = (leap ? '闰' : '') + lunarMonths[month - 1] + '月';
        const eve = i === count - 1 && offset === length - 1;
        return {
          lunar: offset ? lunarDates[offset] : name,
          lunarFull: name + lunarDates[offset],
          festival: eve ? '除夕' : leap ? undefined : lunarDays[month * 100 + offset + 1],
        };
      }
      offset -= length;
    }
    throw new RangeError('农历日期超出范围');
  }

  function info(date) {
    const stamp = new Date(date + 'T00:00:00Z');
    const year = stamp.getUTCFullYear();
    if (!(year >= 1901 && year <= 2099) || stamp.toISOString().slice(0, 10) !== date) {
      throw new RangeError('日历日期须为 1901 至 2099 年间的 YYYY-MM-DD');
    }
    const weekday = stamp.getUTCDay();
    const month = stamp.getUTCMonth() + 1;
    const day = stamp.getUTCDate();
    const md = month * 100 + day;
    const schedule = schedules[year];
    const rest = schedule?.work.includes(md) ? '班' :
      schedule?.off.some(([start, end]) => md >= start && md <= end) ? '休' : '';
    const { lunar, lunarFull, festival } = lunarDate(year, stamp.getTime());
    const festivals = [festival, solarDays[md]].filter(Boolean);
    const week = Math.ceil(day / 7);
    if (month === 5 && weekday === 0 && week === 2) festivals.push('母亲节');
    if (month === 6 && weekday === 0 && week === 3) festivals.push('父亲节');
    if (month === 11 && weekday === 4 && week === 4) festivals.push('感恩节');
    const pair = parseInt(years[year - 1900][5 + month], 16);
    const t = (month - 1) * 2;
    if (termBase[t] + (pair >> 2) === day) festivals.push(terms[t]);
    if (termBase[t + 1] + (pair & 3) === day) festivals.push(terms[t + 1]);
    return { weekday, lunar, lunarFull, festivals, rest, saturday: weekday === 6 };
  }

  globalThis.XhyCalendarDays = Object.freeze({ today, info });
})();
