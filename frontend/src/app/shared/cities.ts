import type { WidgetLang } from '../models/bus.models';

interface CityBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  names: Record<WidgetLang, string>;
}

/** Rough city borders, used only to name the end of a reversed trip. */
const CITIES: readonly CityBox[] = [
  { minLat: 32.74, maxLat: 32.785, minLon: 34.95, maxLon: 34.995, names: { he: 'טירת כרמל', ar: 'طيرة الكرمل', uk: 'Тірат-Кармель', en: 'Tirat Carmel', ru: 'Тират-Кармель' } },
  { minLat: 32.76, maxLat: 32.85, minLon: 34.94, maxLon: 35.07, names: { he: 'חיפה', ar: 'حيفا', uk: 'Хайфа', en: 'Haifa', ru: 'Хайфа' } },
  { minLat: 32.98, maxLat: 33.04, minLon: 35.07, maxLon: 35.13, names: { he: 'נהריה', ar: 'نهاريا', uk: 'Нагарія', en: 'Nahariya', ru: 'Нагария' } },
  { minLat: 32.76, maxLat: 32.82, minLon: 35.50, maxLon: 35.56, names: { he: 'טבריה', ar: 'طبريا', uk: 'Тверія', en: 'Tiberias', ru: 'Тверия' } },
  { minLat: 32.58, maxLat: 32.63, minLon: 35.26, maxLon: 35.33, names: { he: 'עפולה', ar: 'العفولة', uk: 'Афула', en: 'Afula', ru: 'Афула' } },
  { minLat: 32.41, maxLat: 32.47, minLon: 34.88, maxLon: 34.96, names: { he: 'חדרה', ar: 'الخضيرة', uk: 'Хадера', en: 'Hadera', ru: 'Хадера' } },
  { minLat: 32.27, maxLat: 32.36, minLon: 34.83, maxLon: 34.90, names: { he: 'נתניה', ar: 'نتانيا', uk: 'Нетанія', en: 'Netanya', ru: 'Нетания' } },
  { minLat: 32.0, maxLat: 32.15, minLon: 34.74, maxLon: 34.85, names: { he: 'תל אביב', ar: 'تل أبيب', uk: 'Тель-Авів', en: 'Tel Aviv', ru: 'Тель-Авив' } },
  { minLat: 32.06, maxLat: 32.12, minLon: 34.85, maxLon: 34.93, names: { he: 'פתח תקווה', ar: 'بيتح تكفا', uk: 'Петах-Тіква', en: 'Petah Tikva', ru: 'Петах-Тиква' } },
  { minLat: 31.94, maxLat: 32.01, minLon: 34.74, maxLon: 34.84, names: { he: 'ראשון לציון', ar: 'ريشون لتسيون', uk: 'Рішон-ле-Ціон', en: 'Rishon LeZion', ru: 'Ришон-ле-Цион' } },
  { minLat: 31.86, maxLat: 31.93, minLon: 34.77, maxLon: 34.84, names: { he: 'רחובות', ar: 'رحوفوت', uk: 'Реховот', en: 'Rehovot', ru: 'Реховот' } },
  { minLat: 31.87, maxLat: 31.93, minLon: 34.97, maxLon: 35.04, names: { he: 'מודיעין', ar: 'موديعين', uk: 'Модіїн', en: "Modi'in", ru: 'Модиин' } },
  { minLat: 31.76, maxLat: 31.84, minLon: 34.61, maxLon: 34.69, names: { he: 'אשדוד', ar: 'أشدود', uk: 'Ашдоד', en: 'Ashdod', ru: 'Ашдод' } },
  { minLat: 31.64, maxLat: 31.71, minLon: 34.53, maxLon: 34.62, names: { he: 'אשקלון', ar: 'عسقلان', uk: 'Ашкелон', en: 'Ashkelon', ru: 'Ашкелон' } },
  { minLat: 31.74, maxLat: 31.85, minLon: 35.15, maxLon: 35.25, names: { he: 'ירושלים', ar: 'القدس', uk: 'Єрусалим', en: 'Jerusalem', ru: 'Иерусалим' } },
  { minLat: 31.21, maxLat: 31.29, minLon: 34.75, maxLon: 34.84, names: { he: 'באר שבע', ar: 'بئر السبع', uk: 'Беер-Шева', en: "Be'er Sheva", ru: 'Беэр-Шева' } },
  { minLat: 29.52, maxLat: 29.59, minLon: 34.91, maxLon: 34.99, names: { he: 'אילת', ar: 'إيلات', uk: 'Ейлат', en: 'Eilat', ru: 'Эйлат' } }
];

export function cityName(at: { lat: number; lon: number }, lang: WidgetLang): string | null {
  const box = CITIES.find(
    (c) => at.lat >= c.minLat && at.lat <= c.maxLat && at.lon >= c.minLon && at.lon <= c.maxLon
  );
  return box?.names[lang] ?? null;
}
