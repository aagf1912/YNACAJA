import { getVenezuelaDate } from './parserLocal';

export interface DiaSemanaInfo {
  fechaStr: string; // YYYY-MM-DD
  nombreDia: string; // Lunes, Martes, etc.
  diaCorto: string; // Lun, Mar, Mié, etc.
  dateObj: Date;
}

export interface InfoSemanaLunesDomingo {
  lunes: Date;
  domingo: Date;
  semanaInicio: string; // YYYY-MM-DD (Lunes)
  semanaFin: string; // YYYY-MM-DD (Domingo)
  dias: DiaSemanaInfo[];
  rangoTexto: string; // e.g. "Lun 30 Nov - Dom 6 Dic 2026"
}

export type InfoSemanaLunesSabado = InfoSemanaLunesDomingo;

/**
 * Calcula la semana comercial completa de Lunes a Domingo (7 días).
 * Si la fecha base cae en domingo (getDay() === 0), se asocia al lunes precedente
 * para que pertenezca a la semana que arrancó el lunes anterior.
 */
export function getSemanaLunesDomingo(fechaBase?: Date | string): InfoSemanaLunesDomingo {
  let d: Date;
  if (!fechaBase) {
    const vzla = getVenezuelaDate();
    const [y, m, day] = vzla.split('-').map(Number);
    d = new Date(y, m - 1, day, 12, 0, 0);
  } else if (typeof fechaBase === 'string') {
    const [y, m, day] = fechaBase.split('-').map(Number);
    d = new Date(y, m - 1, day, 12, 0, 0);
  } else {
    d = new Date(fechaBase.getFullYear(), fechaBase.getMonth(), fechaBase.getDate(), 12, 0, 0);
  }

  const dayOfWeek = d.getDay(); // 0: Domingo, 1: Lunes, ..., 6: Sábado
  // Si es domingo (0), asociar al lunes anterior (-6 días)
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const lunesDate = new Date(d);
  lunesDate.setDate(d.getDate() + diffToMonday);
  lunesDate.setHours(0, 0, 0, 0);

  const nombresDias = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const diasCortos = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const dias: DiaSemanaInfo[] = [];

  for (let i = 0; i < 7; i++) {
    const cur = new Date(lunesDate);
    cur.setDate(lunesDate.getDate() + i);
    const yyyy = cur.getFullYear();
    const mm = String(cur.getMonth() + 1).padStart(2, '0');
    const dd = String(cur.getDate()).padStart(2, '0');
    dias.push({
      fechaStr: `${yyyy}-${mm}-${dd}`,
      nombreDia: nombresDias[i],
      diaCorto: diasCortos[i],
      dateObj: cur,
    });
  }

  const domingoDate = new Date(dias[6].dateObj);
  domingoDate.setHours(23, 59, 59, 999);

  const formatCorta = (date: Date) => {
    const diaNum = date.getDate();
    const mes = date.toLocaleString('es-VE', { month: 'short' }).replace('.', '');
    return `${diaNum} ${mes.charAt(0).toUpperCase() + mes.slice(1)}`;
  };

  const rangoTexto = `Lun ${formatCorta(lunesDate)} - Dom ${formatCorta(domingoDate)} ${domingoDate.getFullYear()}`;

  return {
    lunes: lunesDate,
    domingo: domingoDate,
    semanaInicio: dias[0].fechaStr,
    semanaFin: dias[6].fechaStr,
    dias,
    rangoTexto,
  };
}

export const getSemanaLunesSabado = getSemanaLunesDomingo;

/**
 * Desplaza una fecha en semanas (+1, -1, etc.)
 */
export function shiftSemana(fechaBase: Date, deltaSemanas: number): Date {
  const nueva = new Date(fechaBase);
  nueva.setDate(nueva.getDate() + deltaSemanas * 7);
  return nueva;
}
