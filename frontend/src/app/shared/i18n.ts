import type { WidgetLang } from '../models/bus.models';

export const SUPPORTED_LANGS: ReadonlyArray<{ code: WidgetLang; name: string }> = [
  { code: 'he', name: 'עברית' },
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'العربية' },
  { code: 'ru', name: 'Русский' },
  { code: 'uk', name: 'Українська' }
];

const LANG_STORAGE_KEY = 'nextbus_lang';

export function isRtl(lang: WidgetLang): boolean {
  return lang === 'he' || lang === 'ar';
}

function asSupported(raw: string | null | undefined): WidgetLang | null {
  const code = (raw ?? '').toLowerCase().split('-')[0].replace(/^iw$/, 'he');
  return SUPPORTED_LANGS.find((l) => l.code === code)?.code ?? null;
}

/** Link parameter, then the saved choice, then the languages of the phone. */
export function detectLang(urlLang: string | null): WidgetLang {
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(LANG_STORAGE_KEY);
  } catch {
    // Storage is blocked: the choice lives until the app is closed.
  }
  const phone = navigator.languages?.map(asSupported).find((l) => l !== null);
  return asSupported(urlLang) ?? asSupported(saved) ?? phone ?? 'en';
}

export function saveLang(lang: WidgetLang): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // See detectLang.
  }
}

const en = {
  language: 'Language',
  back: 'Back',
  close: 'Close',
  loading: 'Loading…',
  retry: 'Try again',

  searchPlaceholder: 'Where to? Address, place or line',
  searchGo: 'Search',
  searchClear: 'Clear',
  voiceStart: 'Search by voice',
  voiceStop: 'Stop recording',

  myLocation: 'My location',
  locating: 'Finding you…',
  locationOff: 'Location is off',
  locationOffTitle: 'We do not know where you are',
  locationOffText:
    'Allow location to see the buses around you. You can also type both points, for example “from Haifa to Tel Aviv”.',
  allowLocation: 'Allow location',
  assumedOrigin: 'Location is off, so the search starts from the south of Haifa.',

  recentTitle: 'Recent',
  recentClear: 'Clear',
  nearbyTitle: 'Buses near you',
  nearbyEmpty: 'There are no bus stops within walking distance.',
  noTrips: 'No trips',

  now: 'Now',
  min: 'min',
  hour: 'h',
  meters: 'm',
  km: 'km',
  live: 'Live',
  timetable: 'Timetable',
  updatedAgo: (sec: number) => `updated ${sec} s ago`,

  tabRoute: 'Route',
  tabMap: 'Map',
  reverse: 'Reverse',
  direct: 'No transfers',
  transfers: (n: number) => (n === 1 ? '1 transfer' : `${n} transfers`),
  leaveNow: 'Leave now',
  leaveIn: (t: string) => `Leave in ${t}`,
  walkTo: (d: string) => `Walk ${d} to the stop`,
  walkToDest: (d: string) => `Walk ${d} to your destination`,
  walkTransfer: (d: string) => `Walk ${d} to the next stop`,
  line: 'Line',
  getOff: 'Get off at',
  rideStops: (n: number, t: string) => `${n} ${n === 1 ? 'stop' : 'stops'} · ${t}`,
  waitTransfer: (t: string) => `Wait ${t}`,
  arrive: 'Arrive',
  stopNumber: 'Stop',

  yourStop: 'Your stop',
  stopsAway: (n: number) => (n === 1 ? '1 stop away' : `${n} stops away`),
  busHere: 'The bus is here',
  allStops: (n: number) => `All stops (${n})`,
  lessStops: 'Fewer stops',
  otherDirection: 'Other direction',
  otherLines: 'Same number nearby',

  noServiceTitle: 'No buses right now',
  noServiceNext: (line: string, when: string) => `Line ${line} runs again ${when}.`,
  noServiceUnknown: 'There are no trips in the timetable for the coming days.',
  fromStop: 'From the stop',
  newSearch: 'New search',

  noPlaceTitle: "We don't know this place",
  noPlaceText: (place: string) => `We could not find “${place}”. Check the spelling, or type a street and a city.`,
  noRouteTitle: 'No bus route found',
  noRouteText: (place: string) => `We found no bus from here to “${place}”. Try a nearby street or stop.`,
  routeToHub: 'Go to the nearest central stop',
  streetStops: 'Choose a stop on this street',

  mismatchTitle: 'Where do you start?',
  mismatchHere: 'I am here',
  mismatchAsked: 'You asked from',
  mismatchConfirm: 'Start from there',
  mismatchCurrent: 'Start from where I am',

  errorTitle: 'Something went wrong',
  errorText: 'The service did not answer. Try again in a moment.',
  offlineTitle: 'No internet',
  offlineText: 'Check the connection and try again.',

  cafesTitle: 'A long wait? Cafés nearby',
  openInMaps: 'Open in Maps',

  mapMe: 'You are here',
  mapFit: 'Show the whole route',
  mapBoard: 'Board',
  mapTransfer: 'Transfer to',

  about: 'About and sources',
  aboutText: 'nextBus is an independent app. It is not a government app, does not represent any government body and is not endorsed by one.',
  aboutSources: 'Official sources of the data',
  aboutSourcesText:
    'Timetables and real-time positions come from open data published by the National Public Transport Authority of Israel:',
  aboutLimits:
    'Real times can differ from what is shown, especially on holidays and during road works. Check important trips with the operator.',
  privacy: 'Privacy',
  terms: 'Terms'
};

export type Messages = typeof en;

const ruStops = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return `${n} остановка`;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${n} остановки`;
  return `${n} остановок`;
};
const ukStops = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return `${n} зупинка`;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${n} зупинки`;
  return `${n} зупинок`;
};

const ru: Messages = {
  language: 'Язык',
  back: 'Назад',
  close: 'Закрыть',
  loading: 'Загружаем…',
  retry: 'Повторить',

  searchPlaceholder: 'Куда? Адрес, место или номер',
  searchGo: 'Найти',
  searchClear: 'Очистить',
  voiceStart: 'Искать голосом',
  voiceStop: 'Остановить запись',

  myLocation: 'Моё место',
  locating: 'Ищем вас…',
  locationOff: 'Геолокация выключена',
  locationOffTitle: 'Мы не знаем, где вы',
  locationOffText:
    'Разрешите геолокацию, чтобы видеть автобусы рядом. Или напишите обе точки: «из Хайфы в Тель-Авив».',
  allowLocation: 'Разрешить',
  assumedOrigin: 'Геолокация выключена, поэтому поиск начат с юга Хайфы.',

  recentTitle: 'Недавние',
  recentClear: 'Очистить',
  nearbyTitle: 'Автобусы рядом',
  nearbyEmpty: 'В пешей доступности нет остановок.',
  noTrips: 'Нет рейсов',

  now: 'Сейчас',
  min: 'мин',
  hour: 'ч',
  meters: 'м',
  km: 'км',
  live: 'Вживую',
  timetable: 'По расписанию',
  updatedAgo: (sec) => `обновлено ${sec} с назад`,

  tabRoute: 'Маршрут',
  tabMap: 'Карта',
  reverse: 'Обратно',
  direct: 'Без пересадок',
  transfers: (n) => (n === 1 ? '1 пересадка' : `${n} пересадки`),
  leaveNow: 'Выходите сейчас',
  leaveIn: (t) => `Выходите через ${t}`,
  walkTo: (d) => `Пешком ${d} до остановки`,
  walkToDest: (d) => `Пешком ${d} до места`,
  walkTransfer: (d) => `Пешком ${d} до другой остановки`,
  line: 'Автобус',
  getOff: 'Выйти на остановке',
  rideStops: (n, t) => `${ruStops(n)} · ${t}`,
  waitTransfer: (t) => `Ждать ${t}`,
  arrive: 'Прибытие',
  stopNumber: 'Остановка',

  yourStop: 'Ваша остановка',
  stopsAway: (n) => `${ruStops(n)} до вас`,
  busHere: 'Автобус здесь',
  allStops: (n) => `Все остановки (${n})`,
  lessStops: 'Свернуть',
  otherDirection: 'Другое направление',
  otherLines: 'Этот же номер рядом',

  noServiceTitle: 'Сейчас автобусы не ходят',
  noServiceNext: (line, when) => `Автобус ${line} снова пойдёт ${when}.`,
  noServiceUnknown: 'В расписании нет рейсов на ближайшие дни.',
  fromStop: 'От остановки',
  newSearch: 'Новый поиск',

  noPlaceTitle: 'Такое место не найдено',
  noPlaceText: (place) => `Мы не нашли «${place}». Проверьте написание или введите улицу и город.`,
  noRouteTitle: 'Автобус не найден',
  noRouteText: (place) => `Отсюда до «${place}» автобуса не нашлось. Попробуйте соседнюю улицу или остановку.`,
  routeToHub: 'Маршрут до ближайшей крупной остановки',
  streetStops: 'Выберите остановку на этой улице',

  mismatchTitle: 'Откуда вы едете?',
  mismatchHere: 'Вы сейчас',
  mismatchAsked: 'В запросе',
  mismatchConfirm: 'Ехать оттуда',
  mismatchCurrent: 'Ехать отсюда, где я',

  errorTitle: 'Что-то пошло не так',
  errorText: 'Сервис не ответил. Попробуйте ещё раз чуть позже.',
  offlineTitle: 'Нет интернета',
  offlineText: 'Проверьте связь и повторите.',

  cafesTitle: 'Долго ждать? Кафе рядом',
  openInMaps: 'Открыть в картах',

  mapMe: 'Вы здесь',
  mapFit: 'Показать весь маршрут',
  mapBoard: 'Посадка',
  mapTransfer: 'Пересадка на',

  about: 'О приложении и источники',
  aboutText: 'nextBus — независимое приложение. Оно не государственное, не представляет государственные органы и не одобрено ими.',
  aboutSources: 'Официальные источники данных',
  aboutSourcesText:
    'Расписание и положение автобусов взяты из открытых данных Национального управления общественного транспорта Израиля:',
  aboutLimits:
    'Время может отличаться от показанного, особенно в праздники и при ремонте дорог. Важные поездки проверяйте у перевозчика.',
  privacy: 'Конфиденциальность',
  terms: 'Условия'
};

const uk: Messages = {
  language: 'Мова',
  back: 'Назад',
  close: 'Закрити',
  loading: 'Завантажуємо…',
  retry: 'Повторити',

  searchPlaceholder: 'Куди? Адреса, місце або номер',
  searchGo: 'Знайти',
  searchClear: 'Очистити',
  voiceStart: 'Шукати голосом',
  voiceStop: 'Зупинити запис',

  myLocation: 'Моє місце',
  locating: 'Шукаємо вас…',
  locationOff: 'Геолокацію вимкнено',
  locationOffTitle: 'Ми не знаємо, де ви',
  locationOffText:
    'Дозвольте геолокацію, щоб бачити автобуси поруч. Або напишіть обидві точки: «из Хайфы в Тель-Авив».',
  allowLocation: 'Дозволити',
  assumedOrigin: 'Геолокацію вимкнено, тому пошук почато з півдня Хайфи.',

  recentTitle: 'Недавні',
  recentClear: 'Очистити',
  nearbyTitle: 'Автобуси поруч',
  nearbyEmpty: 'У пішій доступності немає зупинок.',
  noTrips: 'Немає рейсів',

  now: 'Зараз',
  min: 'хв',
  hour: 'год',
  meters: 'м',
  km: 'км',
  live: 'Наживо',
  timetable: 'За розкладом',
  updatedAgo: (sec) => `оновлено ${sec} с тому`,

  tabRoute: 'Маршрут',
  tabMap: 'Карта',
  reverse: 'Назад',
  direct: 'Без пересадок',
  transfers: (n) => (n === 1 ? '1 пересадка' : `${n} пересадки`),
  leaveNow: 'Виходьте зараз',
  leaveIn: (t) => `Виходьте через ${t}`,
  walkTo: (d) => `Пішки ${d} до зупинки`,
  walkToDest: (d) => `Пішки ${d} до місця`,
  walkTransfer: (d) => `Пішки ${d} до іншої зупинки`,
  line: 'Автобус',
  getOff: 'Вийти на зупинці',
  rideStops: (n, t) => `${ukStops(n)} · ${t}`,
  waitTransfer: (t) => `Чекати ${t}`,
  arrive: 'Прибуття',
  stopNumber: 'Зупинка',

  yourStop: 'Ваша зупинка',
  stopsAway: (n) => `${ukStops(n)} до вас`,
  busHere: 'Автобус тут',
  allStops: (n) => `Усі зупинки (${n})`,
  lessStops: 'Згорнути',
  otherDirection: 'Інший напрямок',
  otherLines: 'Цей самий номер поруч',

  noServiceTitle: 'Зараз автобуси не ходять',
  noServiceNext: (line, when) => `Автобус ${line} знову піде ${when}.`,
  noServiceUnknown: 'У розкладі немає рейсів на найближчі дні.',
  fromStop: 'Від зупинки',
  newSearch: 'Новий пошук',

  noPlaceTitle: 'Такого місця не знайдено',
  noPlaceText: (place) => `Ми не знайшли «${place}». Перевірте написання або введіть вулицю й місто.`,
  noRouteTitle: 'Автобус не знайдено',
  noRouteText: (place) => `Звідси до «${place}» автобуса не знайшлося. Спробуйте сусідню вулицю або зупинку.`,
  routeToHub: 'Маршрут до найближчої великої зупинки',
  streetStops: 'Виберіть зупинку на цій вулиці',

  mismatchTitle: 'Звідки ви їдете?',
  mismatchHere: 'Ви зараз',
  mismatchAsked: 'У запиті',
  mismatchConfirm: 'Їхати звідти',
  mismatchCurrent: 'Їхати звідси, де я',

  errorTitle: 'Щось пішло не так',
  errorText: 'Сервіс не відповів. Спробуйте ще раз трохи згодом.',
  offlineTitle: 'Немає інтернету',
  offlineText: 'Перевірте зв’язок і повторіть.',

  cafesTitle: 'Довго чекати? Кафе поруч',
  openInMaps: 'Відкрити в картах',

  mapMe: 'Ви тут',
  mapFit: 'Показати весь маршрут',
  mapBoard: 'Посадка',
  mapTransfer: 'Пересадка на',

  about: 'Про застосунок і джерела',
  aboutText: 'nextBus — незалежний застосунок. Він не державний, не представляє державні органи й не схвалений ними.',
  aboutSources: 'Офіційні джерела даних',
  aboutSourcesText:
    'Розклад і положення автобусів узято з відкритих даних Національного управління громадського транспорту Ізраїлю:',
  aboutLimits:
    'Час може відрізнятися від показаного, особливо у свята й під час ремонту доріг. Важливі поїздки перевіряйте в перевізника.',
  privacy: 'Конфіденційність',
  terms: 'Умови'
};

const he: Messages = {
  language: 'שפה',
  back: 'חזרה',
  close: 'סגירה',
  loading: 'טוען…',
  retry: 'לנסות שוב',

  searchPlaceholder: 'לאן? כתובת, מקום או מספר קו',
  searchGo: 'חיפוש',
  searchClear: 'ניקוי',
  voiceStart: 'חיפוש קולי',
  voiceStop: 'עצירת ההקלטה',

  myLocation: 'המיקום שלי',
  locating: 'מאתרים אותך…',
  locationOff: 'המיקום כבוי',
  locationOffTitle: 'לא ידוע לנו איפה אתם',
  locationOffText: 'אפשרו גישה למיקום כדי לראות אוטובוסים בסביבה. אפשר גם לכתוב מוצא ויעד: "מחיפה לתל אביב".',
  allowLocation: 'אפשר מיקום',
  assumedOrigin: 'המיקום כבוי, לכן החיפוש מתחיל מדרום חיפה.',

  recentTitle: 'אחרונים',
  recentClear: 'ניקוי',
  nearbyTitle: 'אוטובוסים בסביבה',
  nearbyEmpty: 'אין תחנות במרחק הליכה.',
  noTrips: 'אין נסיעות',

  now: 'עכשיו',
  min: 'דק׳',
  hour: 'שע׳',
  meters: 'מ׳',
  km: 'ק״מ',
  live: 'זמן אמת',
  timetable: 'לפי לוח הזמנים',
  updatedAgo: (sec) => `עודכן לפני ${sec} שנ׳`,

  tabRoute: 'מסלול',
  tabMap: 'מפה',
  reverse: 'מסלול חזור',
  direct: 'ללא החלפות',
  transfers: (n) => (n === 1 ? 'החלפה אחת' : `${n} החלפות`),
  leaveNow: 'צאו עכשיו',
  leaveIn: (t) => `צאו בעוד ${t}`,
  walkTo: (d) => `הליכה של ${d} לתחנה`,
  walkToDest: (d) => `הליכה של ${d} ליעד`,
  walkTransfer: (d) => `הליכה של ${d} לתחנה הבאה`,
  line: 'קו',
  getOff: 'לרדת בתחנה',
  rideStops: (n, t) => `${n === 1 ? 'תחנה אחת' : `${n} תחנות`} · ${t}`,
  waitTransfer: (t) => `המתנה ${t}`,
  arrive: 'הגעה',
  stopNumber: 'תחנה',

  yourStop: 'התחנה שלך',
  stopsAway: (n) => (n === 1 ? 'תחנה אחת ממך' : `${n} תחנות ממך`),
  busHere: 'האוטובוס כאן',
  allStops: (n) => `כל התחנות (${n})`,
  lessStops: 'פחות תחנות',
  otherDirection: 'כיוון נגדי',
  otherLines: 'אותו מספר בסביבה',

  noServiceTitle: 'אין כרגע אוטובוסים',
  noServiceNext: (line, when) => `קו ${line} יוצא שוב ${when}.`,
  noServiceUnknown: 'אין נסיעות בלוח הזמנים לימים הקרובים.',
  fromStop: 'מהתחנה',
  newSearch: 'חיפוש חדש',

  noPlaceTitle: 'לא מצאנו את המקום',
  noPlaceText: (place) => `לא מצאנו את "${place}". בדקו את האיות או הקלידו רחוב ועיר.`,
  noRouteTitle: 'לא נמצא אוטובוס',
  noRouteText: (place) => `לא מצאנו אוטובוס מכאן אל "${place}". נסו רחוב או תחנה סמוכים.`,
  routeToHub: 'מסלול לתחנה המרכזית הקרובה',
  streetStops: 'בחרו תחנה ברחוב הזה',

  mismatchTitle: 'מאיפה יוצאים?',
  mismatchHere: 'המיקום שלך',
  mismatchAsked: 'ביקשת מ',
  mismatchConfirm: 'לצאת משם',
  mismatchCurrent: 'לצאת מהמיקום שלי',

  errorTitle: 'משהו השתבש',
  errorText: 'השירות לא ענה. נסו שוב עוד רגע.',
  offlineTitle: 'אין אינטרנט',
  offlineText: 'בדקו את החיבור ונסו שוב.',

  cafesTitle: 'המתנה ארוכה? בתי קפה בסביבה',
  openInMaps: 'פתיחה במפות',

  mapMe: 'אתם כאן',
  mapFit: 'הצגת כל המסלול',
  mapBoard: 'עלייה',
  mapTransfer: 'החלפה לקו',

  about: 'אודות ומקורות מידע',
  aboutText: 'nextBus היא אפליקציה עצמאית. היא אינה אפליקציה ממשלתית, אינה מייצגת גוף ממשלתי ואינה מאושרת על ידי גוף כזה.',
  aboutSources: 'מקורות המידע הרשמיים',
  aboutSourcesText: 'לוחות הזמנים ומיקומי האוטובוסים מבוססים על מידע פתוח שמפרסמת הרשות הארצית לתחבורה ציבורית:',
  aboutLimits: 'הזמנים בפועל עשויים להיות שונים, במיוחד בחגים ובזמן עבודות בכביש. נסיעות חשובות כדאי לבדוק מול המפעיל.',
  privacy: 'פרטיות',
  terms: 'תנאי שימוש'
};

const ar: Messages = {
  language: 'اللغة',
  back: 'رجوع',
  close: 'إغلاق',
  loading: 'جارٍ التحميل…',
  retry: 'إعادة المحاولة',

  searchPlaceholder: 'إلى أين؟ عنوان أو مكان أو رقم خط',
  searchGo: 'بحث',
  searchClear: 'مسح',
  voiceStart: 'بحث صوتي',
  voiceStop: 'إيقاف التسجيل',

  myLocation: 'موقعي',
  locating: 'جارٍ تحديد موقعك…',
  locationOff: 'الموقع متوقف',
  locationOffTitle: 'لا نعرف أين أنت',
  locationOffText: 'اسمح بالوصول إلى الموقع لرؤية الحافلات القريبة. يمكنك أيضًا كتابة النقطتين بالعبرية أو الإنجليزية: “from Haifa to Tel Aviv”.',
  allowLocation: 'السماح بالموقع',
  assumedOrigin: 'الموقع متوقف، لذلك يبدأ البحث من جنوب حيفا.',

  recentTitle: 'الأخيرة',
  recentClear: 'مسح',
  nearbyTitle: 'حافلات قريبة منك',
  nearbyEmpty: 'لا توجد محطات على مسافة مشي.',
  noTrips: 'لا رحلات',

  now: 'الآن',
  min: 'د',
  hour: 'س',
  meters: 'م',
  km: 'كم',
  live: 'مباشر',
  timetable: 'حسب الجدول',
  updatedAgo: (sec) => `تحديث قبل ${sec} ث`,

  tabRoute: 'المسار',
  tabMap: 'الخريطة',
  reverse: 'العودة',
  direct: 'بدون تبديل',
  transfers: (n) => (n === 1 ? 'تبديل واحد' : `${n} تبديلات`),
  leaveNow: 'اخرج الآن',
  leaveIn: (t) => `اخرج بعد ${t}`,
  walkTo: (d) => `مشي ${d} إلى المحطة`,
  walkToDest: (d) => `مشي ${d} إلى وجهتك`,
  walkTransfer: (d) => `مشي ${d} إلى المحطة التالية`,
  line: 'خط',
  getOff: 'انزل في محطة',
  rideStops: (n, t) => `${n} محطات · ${t}`,
  waitTransfer: (t) => `انتظار ${t}`,
  arrive: 'الوصول',
  stopNumber: 'محطة',

  yourStop: 'محطتك',
  stopsAway: (n) => `على بعد ${n} محطات`,
  busHere: 'الحافلة هنا',
  allStops: (n) => `كل المحطات (${n})`,
  lessStops: 'محطات أقل',
  otherDirection: 'الاتجاه الآخر',
  otherLines: 'نفس الرقم بالقرب منك',

  noServiceTitle: 'لا توجد حافلات الآن',
  noServiceNext: (line, when) => `يعود الخط ${line} للعمل ${when}.`,
  noServiceUnknown: 'لا توجد رحلات في الجدول للأيام القادمة.',
  fromStop: 'من محطة',
  newSearch: 'بحث جديد',

  noPlaceTitle: 'لم نجد هذا المكان',
  noPlaceText: (place) => `لم نجد “${place}”. تحقق من الكتابة أو اكتب شارعًا ومدينة.`,
  noRouteTitle: 'لم نجد حافلة',
  noRouteText: (place) => `لم نجد حافلة من هنا إلى “${place}”. جرّب شارعًا أو محطة قريبة.`,
  routeToHub: 'المسار إلى أقرب محطة مركزية',
  streetStops: 'اختر محطة في هذا الشارع',

  mismatchTitle: 'من أين تنطلق؟',
  mismatchHere: 'موقعك الآن',
  mismatchAsked: 'طلبت من',
  mismatchConfirm: 'الانطلاق من هناك',
  mismatchCurrent: 'الانطلاق من موقعي',

  errorTitle: 'حدث خطأ ما',
  errorText: 'لم تستجب الخدمة. حاول مرة أخرى بعد قليل.',
  offlineTitle: 'لا يوجد إنترنت',
  offlineText: 'تحقق من الاتصال وحاول مرة أخرى.',

  cafesTitle: 'انتظار طويل؟ مقاهٍ قريبة',
  openInMaps: 'فتح في الخرائط',

  mapMe: 'أنت هنا',
  mapFit: 'إظهار المسار كاملًا',
  mapBoard: 'الصعود',
  mapTransfer: 'التبديل إلى',

  about: 'حول التطبيق والمصادر',
  aboutText: 'nextBus تطبيق مستقل. ليس تطبيقًا حكوميًا ولا يمثل أي جهة حكومية ولا يحظى بتأييدها.',
  aboutSources: 'المصادر الرسمية للبيانات',
  aboutSourcesText: 'الجداول ومواقع الحافلات مأخوذة من بيانات مفتوحة تنشرها الهيئة الوطنية للمواصلات العامة في إسرائيل:',
  aboutLimits: 'قد تختلف الأوقات الفعلية، خاصة في الأعياد وأثناء أعمال الطرق. تحقق من الرحلات المهمة لدى المشغّل.',
  privacy: 'الخصوصية',
  terms: 'الشروط'
};

export const MESSAGES: Record<WidgetLang, Messages> = { en, ru, uk, he, ar };
