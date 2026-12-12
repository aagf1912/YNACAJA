import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Download,
  Share2,
  Calendar,
  TrendingDown,
  PieChart as PieIcon,
  BarChart2,
  Store,
  CheckCircle2,
  Loader2,
  X,
  Smartphone,
  Banknote,
  Clock,
  Layers,
  DollarSign,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { toPng } from 'html-to-image';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Movimiento, Puesto, CATEGORIAS_GASTO, NaturalezaMovimiento, CategoriaMovimiento, SaldosInicialesCaja, TransferenciaCaja, normalizarCategoriaGasto } from '../types';
import { calcularMontos, formatNumber, formatPorcentaje, formatUSD, formatVES, limpiarInputDecimal } from '../utils/format';
import { BadgeNaturaleza } from '../components/BadgeNaturaleza';
import { getSemanaLunesDomingo, shiftSemana } from '../utils/dateUtils';
import { getVenezuelaDate } from '../utils/parserLocal';
import { insertMovimientos } from '../services/supabase';
import { obtenerTasaPorFecha } from '../services/bcvService';
import { supabaseUrl, supabaseAnonKey, getAccessTokenFromStorage } from '../lib/supabase';
import { CajaDisponibleCard } from '../components/CajaDisponibleCard';
import { ModalSaldoInicial } from '../components/ModalSaldoInicial';
import { ModalTransferenciaCaja } from '../components/ModalTransferenciaCaja';
import { ResumenMensualView } from '../components/ResumenMensualView';
import { generarYDescargarExcel } from '../utils/exportExcel';

interface Props {
  movimientos: Movimiento[];
  puestos?: Puesto[];
  tasaActual?: number;
  onGuardarMovimientos?: (movs: Omit<Movimiento, 'id' | 'created_at'>[]) => Promise<Movimiento[]>;
  onRecargarDatos?: () => Promise<void>;
}

const normalizarMetodoPago = (
  raw?: string
): 'pago_movil' | 'punto_venta' | 'efectivo_bs' | 'divisa' | null => {
  if (!raw) return null;
  const norm = raw
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  // Divisas / USD / Dólares
  if (
    norm === 'divisa' ||
    norm === 'divisas' ||
    norm.includes('divisa') ||
    norm.includes('dolar') ||
    norm === 'usd' ||
    norm === '$' ||
    norm.includes('usd') ||
    norm.includes('zelle')
  ) {
    return 'divisa';
  }

  // Efectivo Bs
  if (
    norm === 'efectivo_bs' ||
    norm === 'efectivo' ||
    norm.includes('efectivo bs') ||
    norm.includes('efectivo (bs)') ||
    norm === 'bs_efectivo' ||
    norm.includes('billetes bs') ||
    norm.includes('bolivares')
  ) {
    return 'efectivo_bs';
  }

  // Pago Móvil / Digital / Banco
  if (
    norm === 'pago_movil' ||
    norm.includes('pago movil') ||
    norm.includes('pagomovil') ||
    norm === 'pm' ||
    norm.includes('transferencia') ||
    norm.includes('banco')
  ) {
    return 'pago_movil';
  }

  // Punto de Venta
  if (
    norm === 'punto_venta' ||
    norm.includes('punto') ||
    norm === 'pos' ||
    norm.includes('biopago') ||
    norm.includes('tarjeta')
  ) {
    return 'punto_venta';
  }

  return null;
};

export const BalanceView: React.FC<Props> = ({
  movimientos,
  puestos = [],
  tasaActual = 100,
  onGuardarMovimientos,
  onRecargarDatos,
}) => {
  const reportRef = useRef<HTMLDivElement>(null);
  const [compartiendo, setCompartiendo] = useState(false);
  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [filtroPuesto, setFiltroPuesto] = useState<string>('todos');

  // Modo de período: 'semanal' o 'mensual'
  const [periodo, setPeriodo] = useState<'semanal' | 'mensual'>('semanal');
  const [fechaMes, setFechaMes] = useState<Date>(() => new Date());

  // Acordeones para evitar scroll infinito en móvil
  const [detalleDiarioAbierto, setDetalleDiarioAbierto] = useState(false);
  const [categoriasAbierto, setCategoriasAbierto] = useState(false);
  const [graficosAbierto, setGraficosAbierto] = useState(false);

  // Estado de Caja Disponible en tiempo real
  const [movimientosHistoricos, setMovimientosHistoricos] = useState<Movimiento[]>(movimientos);
  const [saldosIniciales, setSaldosIniciales] = useState<SaldosInicialesCaja>({
    digital_bs: 0,
    efectivo_bs: 0,
    divisas_usd: 0,
  });
  const [transferencias, setTransferencias] = useState<TransferenciaCaja[]>([]);
  const [cargandoCaja, setCargandoCaja] = useState<boolean>(false);

  // Modales de caja
  const [modalSaldoInicialAbierto, setModalSaldoInicialAbierto] = useState(false);
  const [modalTransferenciaAbierto, setModalTransferenciaAbierto] = useState(false);

  // Carga global de datos vía fetch directo (movimientos, saldos_iniciales_caja y transferencias_caja)
  const cargarDatosCajaYMovimientos = useCallback(async () => {
    setCargandoCaja(true);
    try {
      const token = getAccessTokenFromStorage() || supabaseAnonKey;
      const headers = {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${token}`,
      };

      // 1. Cargar todos los movimientos históricos
      try {
        const resMovs = await fetch(
          `${supabaseUrl}/rest/v1/movimientos?select=*&order=fecha.desc,created_at.desc`,
          { headers }
        );
        if (resMovs.ok) {
          const dataMovs = await resMovs.json();
          if (Array.isArray(dataMovs)) {
            setMovimientosHistoricos(dataMovs);
          }
        }
      } catch (e) {
        console.warn('Error al cargar movimientos históricos:', e);
      }

      // 2. Cargar saldos iniciales de caja
      try {
        const resSaldos = await fetch(
          `${supabaseUrl}/rest/v1/saldos_iniciales_caja?id=eq.1&select=*`,
          { headers }
        );
        if (resSaldos.ok) {
          const dataSaldos = await resSaldos.json();
          if (Array.isArray(dataSaldos) && dataSaldos.length > 0) {
            setSaldosIniciales({
              id: dataSaldos[0].id,
              digital_bs: Number(dataSaldos[0].digital_bs) || 0,
              efectivo_bs: Number(dataSaldos[0].efectivo_bs) || 0,
              divisas_usd: Number(dataSaldos[0].divisas_usd) || 0,
            });
          }
        }
      } catch (e) {
        console.warn('Error al cargar saldos iniciales:', e);
      }

      // 3. Cargar transferencias de caja
      try {
        const resTrans = await fetch(
          `${supabaseUrl}/rest/v1/transferencias_caja?select=*&order=fecha.desc,created_at.desc`,
          { headers }
        );
        if (resTrans.ok) {
          const dataTrans = await resTrans.json();
          if (Array.isArray(dataTrans)) {
            setTransferencias(dataTrans);
          }
        }
      } catch (e) {
        console.warn('Error al cargar transferencias de caja:', e);
      }
    } finally {
      setCargandoCaja(false);
    }
  }, []);

  useEffect(() => {
    cargarDatosCajaYMovimientos();
  }, [cargarDatosCajaYMovimientos]);

  // Si los movimientos pasados por prop se actualizan (por ejemplo desde App.tsx), sincronizar
  useEffect(() => {
    if (movimientos && movimientos.length > 0) {
      setMovimientosHistoricos(movimientos);
    }
  }, [movimientos]);

  // Cálculo en tiempo real de la Caja Disponible en cada bolsillo
  const cajaDisponible = useMemo(() => {
    let digitalBs = saldosIniciales.digital_bs || 0;
    let efectivoBs = saldosIniciales.efectivo_bs || 0;
    let divisasUsd = saldosIniciales.divisas_usd || 0;

    const baseMovs = movimientosHistoricos.length > 0 ? movimientosHistoricos : movimientos;

    for (const m of baseMovs) {
      if (m.categoria === 'Descuento Tardanza') continue;
      const tipoNorm = (m.tipo || '').toString().toLowerCase().trim();
      const esVenta = tipoNorm === 'venta' || tipoNorm === 'ingreso';
      const esGasto = tipoNorm === 'gasto' || tipoNorm === 'egreso';
      if (!esVenta && !esGasto) continue;

      const tasaMov = Number(m.tasa_aplicada) || Number(m.tasa) || (tasaActual > 0 ? tasaActual : 100);
      const montoOrig = Math.abs(Number(m.monto_original) || 0);
      const moneda = (m.moneda_original || m.moneda || '').toUpperCase();
      const metodoNorm = normalizarMetodoPago(m.metodo_pago);
      const esUSD = moneda === 'USD' || metodoNorm === 'divisa';

      const montoBs =
        m.monto_bs !== undefined && m.monto_bs !== null && !isNaN(Number(m.monto_bs)) && Number(m.monto_bs) !== 0
          ? Math.abs(Number(m.monto_bs))
          : (esUSD ? montoOrig * tasaMov : montoOrig);

      const montoUsd =
        m.monto_usd !== undefined && m.monto_usd !== null && !isNaN(Number(m.monto_usd)) && Number(m.monto_usd) !== 0
          ? Math.abs(Number(m.monto_usd))
          : (esUSD ? montoOrig : (tasaMov > 0 ? montoOrig / tasaMov : 0));

      if (metodoNorm === 'pago_movil' || metodoNorm === 'punto_venta') {
        if (esVenta) digitalBs += montoBs;
        if (esGasto) digitalBs -= montoBs;
      } else if (metodoNorm === 'efectivo_bs') {
        if (esVenta) efectivoBs += montoBs;
        if (esGasto) efectivoBs -= montoBs;
      } else if (metodoNorm === 'divisa' || (!metodoNorm && esUSD)) {
        if (esVenta) divisasUsd += montoUsd;
        if (esGasto) divisasUsd -= montoUsd;
      }
    }

    for (const t of transferencias) {
      const montoDestino = Math.abs(Number(t.monto_destino ?? t.monto_recibido ?? t.monto ?? 0));
      const montoOrigen = Math.abs(Number(t.monto_origen ?? t.monto_salida ?? t.monto ?? 0));

      // Sumar al destino
      if (t.destino === 'digital_bs') digitalBs += montoDestino;
      else if (t.destino === 'efectivo_bs') efectivoBs += montoDestino;
      else if (t.destino === 'divisas_usd') divisasUsd += montoDestino;

      // Restar del origen
      if (t.origen === 'digital_bs') digitalBs -= montoOrigen;
      else if (t.origen === 'efectivo_bs') efectivoBs -= montoOrigen;
      else if (t.origen === 'divisas_usd') divisasUsd -= montoOrigen;
    }

    const limpiarCero = (val: number): number => {
      if (isNaN(val) || Math.abs(val) < 0.005 || Object.is(val, -0)) return 0;
      return val;
    };

    const dBs = limpiarCero(digitalBs);
    const eBs = limpiarCero(efectivoBs);
    const dUsd = limpiarCero(divisasUsd);
    const tasaBcvOficial = tasaActual > 0 ? tasaActual : 100;
    const totUsd = limpiarCero(dUsd + (dBs + eBs) / tasaBcvOficial);
    const totBs = limpiarCero(dUsd * tasaBcvOficial + dBs + eBs);

    return {
      digitalBs: dBs,
      efectivoBs: eBs,
      divisasUsd: dUsd,
      totalConsolidadoUsd: totUsd,
      totalConsolidadoBs: totBs,
    };
  }, [saldosIniciales, movimientosHistoricos, movimientos, transferencias, tasaActual]);

  // Fecha base para la semana (por defecto hoy)
  const [fechaSemana, setFechaSemana] = useState<Date>(() => new Date());
  const [liquidandoPuestoId, setLiquidandoPuestoId] = useState<string | null>(null);

  // Calcula lunes a domingo de la semana seleccionada (7 días completos)
  const infoSemana = useMemo(() => {
    return getSemanaLunesDomingo(fechaSemana);
  }, [fechaSemana]);

  const { dias: diasSemana, rangoTexto } = infoSemana;

  // Domingo de la semana seleccionada (cierre de semana: infoSemana.semanaFin)
  const fechaDomingoSemana = infoSemana.semanaFin;

  // Todos los movimientos dentro de la semana (Lunes a Domingo)
  const movimientosSemana = useMemo(() => {
    const base = movimientosHistoricos.length > 0 ? movimientosHistoricos : movimientos;
    return base.filter(
      (m) => m.fecha >= infoSemana.semanaInicio && m.fecha <= infoSemana.semanaFin
    );
  }, [movimientosHistoricos, movimientos, infoSemana.semanaInicio, infoSemana.semanaFin]);

  // Movimientos de pago/adelanto de comisiones y descuentos por tardanza dentro de la semana completa (Lunes a Domingo)
  const movimientosComisionSemana = useMemo(() => {
    const base = movimientosHistoricos.length > 0 ? movimientosHistoricos : movimientos;
    return base.filter(
      (m) =>
        m.fecha >= infoSemana.semanaInicio &&
        m.fecha <= fechaDomingoSemana &&
        m.tipo === 'gasto' &&
        (m.categoria === 'Sueldos / Comisiones' ||
          m.categoria === 'Nómina / Sueldos' ||
          m.categoria === 'Descuento Tardanza')
    );
  }, [movimientosHistoricos, movimientos, infoSemana.semanaInicio, fechaDomingoSemana]);

  // Estado para el modal de pago de comisiones
  interface ModalPagarComisionData {
    puestoId: string;
    puestoNombre: string;
    totalVentasUSD: number;
    comisionPorcentaje: number;
    comisionUSD: number; // Monto exacto a liquidar en esta transacción (saldo pendiente)
    comisionTotalUSD: number;
    yaPagadoUSD: number;
  }
  const [pagoModalData, setPagoModalData] = useState<ModalPagarComisionData | null>(null);
  const [montoUSDInput, setMontoUSDInput] = useState<string>('');
  const [tasaPagoComision, setTasaPagoComision] = useState<string>('');
  const [metodoPagoComision, setMetodoPagoComision] = useState<'pago_movil' | 'efectivo_bs'>('pago_movil');
  const [modoPagoComision, setModoPagoComision] = useState<'unico' | 'mixto'>('unico');
  const [comisionPagoMovilBs, setComisionPagoMovilBs] = useState<string>('');
  const [comisionEfectivoBs, setComisionEfectivoBs] = useState<string>('');
  const [comisionDivisasUSD, setComisionDivisasUSD] = useState<string>('');

  // Cálculos en vivo para Pago Mixto de comisiones
  const tasaComisionNum = parseFloat(tasaPagoComision) || tasaActual || 100;
  const numComisionPagoMovil = parseFloat(comisionPagoMovilBs.replace(',', '.')) || 0;
  const numComisionEfectivo = parseFloat(comisionEfectivoBs.replace(',', '.')) || 0;
  const numComisionDivisas = parseFloat(comisionDivisasUSD.replace(',', '.')) || 0;
  const totalComisionMixtoBs = numComisionPagoMovil + numComisionEfectivo + (numComisionDivisas * tasaComisionNum);
  const totalComisionMixtoUSD = tasaComisionNum > 0 ? totalComisionMixtoBs / tasaComisionNum : 0;

  // Abrir modal de pago de comisión con datos precargados (liquidar saldo pendiente o adelanto)
  const handleAbrirModalPago = (
    p: {
      id: string;
      nombre: string;
      totalUSD: number;
      porcentaje: number;
      comisionUSD: number;
      yaPagadoUsd: number;
      pendienteUsd: number;
    },
    esAdelanto = false
  ) => {
    if (p.id === 'sin-puesto') return;
    setTasaPagoComision(tasaActual > 0 ? String(tasaActual) : '100');
    setMetodoPagoComision('pago_movil');
    setModoPagoComision('unico');
    setComisionPagoMovilBs('');
    setComisionEfectivoBs('');
    setComisionDivisasUSD('');
    const valorInicialUSD = esAdelanto ? '' : (p.pendienteUsd > 0 ? String(p.pendienteUsd) : '');
    setMontoUSDInput(valorInicialUSD);
    setPagoModalData({
      puestoId: p.id,
      puestoNombre: p.nombre,
      totalVentasUSD: p.totalUSD,
      comisionPorcentaje: p.porcentaje,
      comisionUSD: p.pendienteUsd,
      comisionTotalUSD: p.comisionUSD,
      yaPagadoUSD: p.yaPagadoUsd,
    });
  };

  // Confirmar y registrar pago o adelanto de comisión únicamente en public.movimientos
  const handleConfirmarPago = async () => {
    if (!pagoModalData || liquidandoPuestoId) return;

    const tasaNum = parseFloat(tasaPagoComision);
    if (isNaN(tasaNum) || tasaNum <= 0) {
      alert('Ingresa una tasa BCV válida mayor a 0.');
      return;
    }

    const { puestoId, puestoNombre, comisionUSD } = pagoModalData;
    const fechaHoyVzla = getVenezuelaDate();
    const fechaPago =
      fechaHoyVzla >= infoSemana.semanaInicio && fechaHoyVzla <= fechaDomingoSemana
        ? fechaHoyVzla
        : infoSemana.semanaFin;

    const montoUSDNum = parseFloat(montoUSDInput.replace(',', '.'));
    if (isNaN(montoUSDNum) || montoUSDNum <= 0) {
      alert('Ingresa un Monto Final a Pagar en dólares ($ USD) válido mayor a 0.');
      return;
    }

    const bonoRedondeo =
      comisionUSD > 0 && montoUSDNum > comisionUSD
        ? Number((montoUSDNum - comisionUSD).toFixed(2))
        : 0;
    const montoBaseUSD = bonoRedondeo > 0 ? comisionUSD : montoUSDNum;
    const esPagoTotal = comisionUSD > 0 && montoUSDNum >= comisionUSD - 0.01;
    const descBase = esPagoTotal
      ? `Liquidación Comisión ${puestoNombre} (${infoSemana.rangoTexto})`
      : `Adelanto Comisión ${puestoNombre}`;
    const descBono = `Bono Redondeo ${puestoNombre} (${infoSemana.rangoTexto})`;

    // FLUJO PAGO MIXTO
    if (modoPagoComision === 'mixto') {
      const numPagoMovil = parseFloat(comisionPagoMovilBs.replace(',', '.')) || 0;
      const numEfectivo = parseFloat(comisionEfectivoBs.replace(',', '.')) || 0;
      const numDivisas = parseFloat(comisionDivisasUSD.replace(',', '.')) || 0;

      const camposConMonto =
        (numPagoMovil > 0 ? 1 : 0) +
        (numEfectivo > 0 ? 1 : 0) +
        (numDivisas > 0 ? 1 : 0);

      if (camposConMonto === 0) {
        alert('Ingresa un monto válido mayor a 0 en al menos uno de los métodos de pago mixto.');
        return;
      }

      const totalBsCalculado = numPagoMovil + numEfectivo + (numDivisas * tasaNum);
      const totalUSDCalculado = tasaNum > 0 ? totalBsCalculado / tasaNum : 0;

      if (Math.abs(totalUSDCalculado - montoUSDNum) > 0.02) {
        alert(
          `La suma de los métodos (${formatUSD(totalUSDCalculado)}) debe coincidir con el Monto Final a Pagar (${formatUSD(montoUSDNum)}).`
        );
        return;
      }

      const descPagoMixto = `${descBase} (Pago Mixto)`;
      const movsParaInsertar: any[] = [];

      const bolsillos: Array<{
        metodo: 'pago_movil' | 'efectivo_bs' | 'divisa';
        moneda: 'VES' | 'USD';
        orig: number;
        usd: number;
      }> = [];

      if (numPagoMovil > 0) {
        bolsillos.push({
          metodo: 'pago_movil',
          moneda: 'VES',
          orig: Math.round(numPagoMovil * 100) / 100,
          usd: numPagoMovil / tasaNum,
        });
      }
      if (numEfectivo > 0) {
        bolsillos.push({
          metodo: 'efectivo_bs',
          moneda: 'VES',
          orig: Math.round(numEfectivo * 100) / 100,
          usd: numEfectivo / tasaNum,
        });
      }
      if (numDivisas > 0) {
        bolsillos.push({
          metodo: 'divisa',
          moneda: 'USD',
          orig: Math.round(numDivisas * 100) / 100,
          usd: numDivisas,
        });
      }

      let restanteBaseUSD = bonoRedondeo > 0 ? comisionUSD : Infinity;

      for (const b of bolsillos) {
        if (restanteBaseUSD <= 0.005) {
          // Todo este bolsillo corresponde al Bono Redondeo
          const mBs = b.moneda === 'VES' ? b.orig : Math.round(b.orig * tasaNum * 100) / 100;
          const mUsd = b.moneda === 'USD' ? b.orig : Math.round((b.orig / tasaNum) * 100) / 100;
          movsParaInsertar.push({
            fecha: fechaPago,
            descripcion: descBono,
            tipo: 'gasto',
            naturaleza: 'Negocio',
            categoria: 'Sueldos / Comisiones',
            metodo_pago: b.metodo,
            moneda_original: b.moneda,
            moneda: b.moneda,
            monto_original: b.orig,
            tasa_aplicada: tasaNum,
            tasa: tasaNum,
            tasa_bcv: tasaNum,
            monto_bs: mBs,
            monto_usd: mUsd,
            puesto_id: puestoId,
          });
        } else if (b.usd <= restanteBaseUSD + 0.005) {
          // Todo este bolsillo se aplica al pago base
          const mBs = b.moneda === 'VES' ? b.orig : Math.round(b.orig * tasaNum * 100) / 100;
          const mUsd = b.moneda === 'USD' ? b.orig : Math.round((b.orig / tasaNum) * 100) / 100;
          movsParaInsertar.push({
            fecha: fechaPago,
            descripcion: descPagoMixto,
            tipo: 'gasto',
            naturaleza: 'Negocio',
            categoria: 'Sueldos / Comisiones',
            metodo_pago: b.metodo,
            moneda_original: b.moneda,
            moneda: b.moneda,
            monto_original: b.orig,
            tasa_aplicada: tasaNum,
            tasa: tasaNum,
            tasa_bcv: tasaNum,
            monto_bs: mBs,
            monto_usd: mUsd,
            puesto_id: puestoId,
          });
          restanteBaseUSD = Math.max(0, restanteBaseUSD - b.usd);
        } else {
          // Este bolsillo cubre lo que falta del pago base y el sobrante va a Bono Redondeo
          const baseUsd = Math.round(restanteBaseUSD * 100) / 100;
          const baseBs = Math.round(baseUsd * tasaNum * 100) / 100;
          const baseOrig = b.moneda === 'USD' ? baseUsd : baseBs;

          movsParaInsertar.push({
            fecha: fechaPago,
            descripcion: descPagoMixto,
            tipo: 'gasto',
            naturaleza: 'Negocio',
            categoria: 'Sueldos / Comisiones',
            metodo_pago: b.metodo,
            moneda_original: b.moneda,
            moneda: b.moneda,
            monto_original: baseOrig,
            tasa_aplicada: tasaNum,
            tasa: tasaNum,
            tasa_bcv: tasaNum,
            monto_bs: baseBs,
            monto_usd: baseUsd,
            puesto_id: puestoId,
          });

          const bonoOrig = Math.round((b.orig - baseOrig) * 100) / 100;
          const bonoBs = b.moneda === 'VES' ? bonoOrig : Math.round(bonoOrig * tasaNum * 100) / 100;
          const bonoUsd = b.moneda === 'USD' ? bonoOrig : Math.round((bonoOrig / tasaNum) * 100) / 100;

          if (bonoOrig > 0) {
            movsParaInsertar.push({
              fecha: fechaPago,
              descripcion: descBono,
              tipo: 'gasto',
              naturaleza: 'Negocio',
              categoria: 'Sueldos / Comisiones',
              metodo_pago: b.metodo,
              moneda_original: b.moneda,
              moneda: b.moneda,
              monto_original: bonoOrig,
              tasa_aplicada: tasaNum,
              tasa: tasaNum,
              tasa_bcv: tasaNum,
              monto_bs: bonoBs,
              monto_usd: bonoUsd,
              puesto_id: puestoId,
            });
          }

          restanteBaseUSD = 0;
        }
      }

      setLiquidandoPuestoId(puestoId);
      try {
        await insertMovimientos(movsParaInsertar);

        // Cerrar modal
        setPagoModalData(null);

        // Recargar movimientos para actualizar inmediatamente la interfaz
        await cargarDatosCajaYMovimientos();
        if (onRecargarDatos) {
          await onRecargarDatos();
        }
      } catch (err: any) {
        console.error('Error al registrar pago mixto de comisión:', err);
        alert(err?.message || 'Error al procesar el pago mixto de comisión.');
      } finally {
        setLiquidandoPuestoId(null);
      }
      return;
    }

    // FLUJO PAGO ÚNICO (Separando pago base y Bono Redondeo si aplica)
    const montoBaseBsCalculado = Math.round(montoBaseUSD * tasaNum * 100) / 100;
    const movsUnico: any[] = [
      {
        fecha: fechaPago,
        descripcion: descBase,
        tipo: 'gasto',
        naturaleza: 'Negocio',
        categoria: 'Sueldos / Comisiones',
        metodo_pago: metodoPagoComision,
        moneda_original: 'VES',
        moneda: 'VES',
        monto_original: montoBaseBsCalculado,
        tasa_aplicada: tasaNum,
        tasa: tasaNum,
        tasa_bcv: tasaNum,
        monto_bs: montoBaseBsCalculado,
        monto_usd: montoBaseUSD,
        puesto_id: puestoId,
      },
    ];

    if (bonoRedondeo > 0) {
      const bonoBsCalculado = Math.round(bonoRedondeo * tasaNum * 100) / 100;
      movsUnico.push({
        fecha: fechaPago,
        descripcion: descBono,
        tipo: 'gasto',
        naturaleza: 'Negocio',
        categoria: 'Sueldos / Comisiones',
        metodo_pago: metodoPagoComision,
        moneda_original: 'VES',
        moneda: 'VES',
        monto_original: bonoBsCalculado,
        tasa_aplicada: tasaNum,
        tasa: tasaNum,
        tasa_bcv: tasaNum,
        monto_bs: bonoBsCalculado,
        monto_usd: bonoRedondeo,
        puesto_id: puestoId,
      });
    }

    setLiquidandoPuestoId(puestoId);
    try {
      await insertMovimientos(movsUnico);

      // Cerrar modal
      setPagoModalData(null);

      // Recargar movimientos para actualizar inmediatamente la interfaz
      await cargarDatosCajaYMovimientos();
      if (onRecargarDatos) {
        await onRecargarDatos();
      }
    } catch (err: any) {
      console.error('Error al registrar pago de comisión:', err);
      alert(err?.message || 'Error al procesar el pago de comisión.');
    } finally {
      setLiquidandoPuestoId(null);
    }
  };

  // ======================================================================
  // MODAL Y LÓGICA: DESCUENTO POR TARDANZA (sin afectar caja/banco)
  // ======================================================================
  const [tardanzaModalData, setTardanzaModalData] = useState<{
    puestoId: string;
    puestoNombre: string;
  } | null>(null);
  const [tardanzaFecha, setTardanzaFecha] = useState<string>(() => getVenezuelaDate());
  const [tardanzaMontoUSD, setTardanzaMontoUSD] = useState<string>('1.00');
  const [tardanzaTasa, setTardanzaTasa] = useState<string>('');
  const [tardanzaMotivo, setTardanzaMotivo] = useState<string>('');
  const [buscandoTasaTardanza, setBuscandoTasaTardanza] = useState<boolean>(false);
  const [guardandoTardanza, setGuardandoTardanza] = useState<boolean>(false);

  const handleAbrirModalTardanza = (p: { id: string; nombre: string }) => {
    if (p.id === 'sin-puesto') return;
    const hoyVzla = getVenezuelaDate();
    setTardanzaFecha(hoyVzla);
    setTardanzaMontoUSD('1.00');
    setTardanzaTasa(tasaActual > 0 ? String(tasaActual) : '100');
    setTardanzaMotivo('');
    setTardanzaModalData({ puestoId: p.id, puestoNombre: p.nombre });
  };

  useEffect(() => {
    if (!tardanzaModalData || !tardanzaFecha) return;
    let cancelado = false;
    const cargarTasa = async () => {
      setBuscandoTasaTardanza(true);
      try {
        const t = await obtenerTasaPorFecha(tardanzaFecha, tasaActual);
        if (!cancelado && t > 0) {
          setTardanzaTasa(String(t));
        }
      } finally {
        if (!cancelado) setBuscandoTasaTardanza(false);
      }
    };
    cargarTasa();
    return () => {
      cancelado = true;
    };
  }, [tardanzaModalData, tardanzaFecha, tasaActual]);

  const handleConfirmarTardanza = async () => {
    if (!tardanzaModalData || guardandoTardanza) return;

    const montoUSDNum = parseFloat(tardanzaMontoUSD.replace(',', '.'));
    if (isNaN(montoUSDNum) || montoUSDNum <= 0) {
      alert('Ingresa un monto de descuento en USD ($) mayor a 0.');
      return;
    }

    const tasaNum = parseFloat(tardanzaTasa.replace(',', '.')) || tasaActual || 100;
    const montoBsCalculado = Math.round(montoUSDNum * tasaNum * 100) / 100;
    const descFinal = tardanzaMotivo.trim() || 'Descuento por tardanza';

    setGuardandoTardanza(true);
    try {
      await insertMovimientos([
        {
          fecha: tardanzaFecha,
          descripcion: descFinal,
          tipo: 'gasto',
          naturaleza: 'Negocio',
          categoria: 'Descuento Tardanza',
          metodo_pago: 'efectivo_bs',
          moneda_original: 'USD',
          moneda: 'USD',
          monto_original: montoUSDNum,
          tasa_aplicada: tasaNum,
          tasa: tasaNum,
          monto_usd: montoUSDNum,
          monto_bs: montoBsCalculado,
          puesto_id: tardanzaModalData.puestoId,
        },
      ]);

      setTardanzaModalData(null);
      await cargarDatosCajaYMovimientos();
      if (onRecargarDatos) {
        await onRecargarDatos();
      }
    } catch (err: any) {
      console.error('Error al registrar descuento por tardanza:', err);
      alert(err?.message || 'Error al guardar el descuento por tardanza.');
    } finally {
      setGuardandoTardanza(false);
    }
  };

  // Movimientos de la semana filtrados por puesto (si está activo un filtro)
  const movimientosSemanaFiltrados = useMemo(() => {
    if (filtroPuesto === 'todos') return movimientosSemana;
    return movimientosSemana.filter((m) => m.puesto_id === filtroPuesto);
  }, [movimientosSemana, filtroPuesto]);

  // Nombre del puesto actualmente filtrado
  const nombreFiltroPuesto = useMemo(() => {
    if (filtroPuesto === 'todos') return 'Todos los puestos';
    const match = puestos.find((p) => p.id === filtroPuesto);
    return match ? match.nombre : 'Puesto seleccionado';
  }, [filtroPuesto, puestos]);

  // 1. KPI Totales (incluyendo separación visual entre Gastos Operativos y Retiros Personales)
  const {
    totalIngresosUSD,
    totalGastosUSD,
    gastosOperativosUSD,
    retirosPersonalesUSD,
    balanceNetoUSD,
    totalIngresosBs,
    totalGastosBs,
    balanceNetoBs,
  } = useMemo(() => {
    let ingUSD = 0;
    let gasUSD = 0;
    let gasOpUSD = 0;
    let retPersUSD = 0;
    let ingBs = 0;
    let gasBs = 0;

    for (const m of movimientosSemanaFiltrados) {
      if (m.categoria === 'Descuento Tardanza') continue;
      const { monto_usd, monto_bs } = calcularMontos(m);
      if (m.tipo === 'venta' || m.tipo === 'ingreso') {
        ingUSD += monto_usd;
        ingBs += monto_bs;
      } else {
        gasUSD += monto_usd;
        gasBs += monto_bs;
        if (m.naturaleza === 'Personal') {
          retPersUSD += monto_usd;
        } else {
          gasOpUSD += monto_usd;
        }
      }
    }

    const bUSD = ingUSD - gasUSD;
    const bBs = ingBs - gasBs;

    return {
      totalIngresosUSD: ingUSD,
      totalGastosUSD: gasUSD,
      gastosOperativosUSD: gasOpUSD,
      retirosPersonalesUSD: retPersUSD,
      balanceNetoUSD: Math.abs(bUSD) < 0.005 || Object.is(bUSD, -0) ? 0 : bUSD,
      totalIngresosBs: ingBs,
      totalGastosBs: gasBs,
      balanceNetoBs: Math.abs(bBs) < 0.005 || Object.is(bBs, -0) ? 0 : bBs,
    };
  }, [movimientosSemanaFiltrados]);

  // 2. Resumen por Puesto de Venta (Ventas, Comisión, Liquidaciones Parciales y Saldo Pendiente)
  const resumenPorPuesto = useMemo(() => {
    const items = puestos.map((p) => {
      const ventasPuesto = movimientosSemana.filter(
        (m) => (m.tipo === 'venta' || m.tipo === 'ingreso') && m.puesto_id === p.id
      );
      let totalUSD = 0;
      let totalBs = 0;

      for (const v of ventasPuesto) {
        const { monto_usd, monto_bs } = calcularMontos(v);
        totalUSD += monto_usd;
        totalBs += monto_bs;
      }

      const pct = Number(p.porcentaje_comision) || 22.0;
      const comisionUSD = Math.round(((totalUSD * pct) / 100) * 100) / 100;
      const netoUSD = Math.round((totalUSD - comisionUSD) * 100) / 100;

      // Pagos de comisión, adelantos y descuentos por tardanza registrados exclusivamente en public.movimientos
      const movsComPuesto = movimientosComisionSemana.filter((m) => m.puesto_id === p.id);

      let adelantosUsd = 0;
      let adelantosBs = 0;
      let liquidadoUsd = 0;
      let liquidadoBs = 0;
      let bonoRedondeoMovUsd = 0;
      let bonoRedondeoMovBs = 0;
      let tardanzasUsd = 0;
      let tardanzasBs = 0;

      for (const m of movsComPuesto) {
        const { monto_usd, monto_bs } = calcularMontos(m);
        if (m.categoria === 'Descuento Tardanza') {
          tardanzasUsd += monto_usd;
          tardanzasBs += monto_bs;
        } else {
          const descLower = (m.descripcion || '').toLowerCase();
          if (descLower.includes('bono redondeo')) {
            // Bono / regalo por redondeo: NO se descuenta de las comisiones del vendedor
            bonoRedondeoMovUsd += monto_usd;
            bonoRedondeoMovBs += monto_bs;
          } else if (descLower.includes('liquidación') || descLower.includes('liquidacion')) {
            liquidadoUsd += monto_usd;
            liquidadoBs += monto_bs;
          } else {
            adelantosUsd += monto_usd;
            adelantosBs += monto_bs;
          }
        }
      }
      adelantosUsd = Math.round(adelantosUsd * 100) / 100;
      adelantosBs = Math.round(adelantosBs * 100) / 100;
      liquidadoUsd = Math.round(liquidadoUsd * 100) / 100;
      liquidadoBs = Math.round(liquidadoBs * 100) / 100;
      bonoRedondeoMovUsd = Math.round(bonoRedondeoMovUsd * 100) / 100;
      bonoRedondeoMovBs = Math.round(bonoRedondeoMovBs * 100) / 100;
      tardanzasUsd = Math.round(tardanzasUsd * 100) / 100;
      tardanzasBs = Math.round(tardanzasBs * 100) / 100;

      const yaPagadoUsd = Math.round((adelantosUsd + liquidadoUsd) * 100) / 100;
      const yaPagadoBs = Math.round((adelantosBs + liquidadoBs) * 100) / 100;

      const netoAntesLiquidar = Math.max(
        0,
        Number((comisionUSD - tardanzasUsd - adelantosUsd).toFixed(2))
      );
      const redondeoLegacyUsd =
        liquidadoUsd > netoAntesLiquidar
          ? Math.round((liquidadoUsd - netoAntesLiquidar) * 100) / 100
          : 0;
      const redondeoUsd = Math.round((bonoRedondeoMovUsd + redondeoLegacyUsd) * 100) / 100;

      const pendienteUsd = Math.max(
        0,
        Number((comisionUSD - tardanzasUsd - adelantosUsd - liquidadoUsd).toFixed(2))
      );

      return {
        id: p.id,
        nombre: p.nombre,
        porcentaje: pct,
        ventasCount: ventasPuesto.length,
        totalUSD,
        totalBs,
        comisionUSD,
        netoUSD,
        adelantosUsd,
        adelantosBs,
        liquidadoUsd,
        liquidadoBs,
        redondeoUsd,
        bonoRedondeoMovUsd,
        bonoRedondeoMovBs,
        yaPagadoUsd,
        yaPagadoBs,
        tardanzasUsd,
        tardanzasBs,
        pendienteUsd,
      };
    });

    // Detectar si hay ventas registradas sin puesto
    const ventasSinPuesto = movimientosSemana.filter(
      (m) => (m.tipo === 'venta' || m.tipo === 'ingreso') && !m.puesto_id
    );
    if (ventasSinPuesto.length > 0) {
      let totalSinPuestoUSD = 0;
      let totalSinPuestoBs = 0;
      for (const v of ventasSinPuesto) {
        const { monto_usd, monto_bs } = calcularMontos(v);
        totalSinPuestoUSD += monto_usd;
        totalSinPuestoBs += monto_bs;
      }
      items.push({
        id: 'sin-puesto',
        nombre: 'Ventas Generales (Sin puesto)',
        porcentaje: 0,
        ventasCount: ventasSinPuesto.length,
        totalUSD: totalSinPuestoUSD,
        totalBs: totalSinPuestoBs,
        comisionUSD: 0,
        netoUSD: totalSinPuestoUSD,
        adelantosUsd: 0,
        adelantosBs: 0,
        liquidadoUsd: 0,
        liquidadoBs: 0,
        redondeoUsd: 0,
        bonoRedondeoMovUsd: 0,
        bonoRedondeoMovBs: 0,
        yaPagadoUsd: 0,
        yaPagadoBs: 0,
        tardanzasUsd: 0,
        tardanzasBs: 0,
        pendienteUsd: 0,
      });
    }

    const totalVentas = items.reduce((acc, i) => acc + i.totalUSD, 0);
    const totalComision = items.reduce((acc, i) => acc + i.comisionUSD, 0);
    const totalNeto = items.reduce((acc, i) => acc + i.netoUSD, 0);
    const totalAdelantos = items.reduce((acc, i) => acc + i.adelantosUsd, 0);
    const totalLiquidado = items.reduce((acc, i) => acc + i.liquidadoUsd, 0);
    const totalRedondeo = items.reduce((acc, i) => acc + i.redondeoUsd, 0);
    const totalYaPagado = items.reduce((acc, i) => acc + i.yaPagadoUsd, 0);
    const totalTardanzas = items.reduce((acc, i) => acc + i.tardanzasUsd, 0);
    const totalPendiente = items.reduce((acc, i) => acc + i.pendienteUsd, 0);

    return {
      items,
      totalVentas,
      totalComision,
      totalNeto,
      totalAdelantos,
      totalLiquidado,
      totalRedondeo,
      totalYaPagado,
      totalTardanzas,
      totalPendiente,
    };
  }, [puestos, movimientosSemana, movimientosComisionSemana]);

  // 3. Resumen de Ingresos por Método de Pago (reconociendo variantes de nombres)
  const ingresosPorMetodo = useMemo(() => {
    const metodos = {
      pago_movil: { bs: 0, usd: 0 },
      punto_venta: { bs: 0, usd: 0 },
      efectivo_bs: { bs: 0, usd: 0 },
      divisa: { bs: 0, usd: 0 },
    };

    for (const m of movimientosSemanaFiltrados) {
      if (m.tipo === 'venta' || m.tipo === 'ingreso') {
        const { monto_usd, monto_bs } = calcularMontos(m);
        const key = normalizarMetodoPago(m.metodo_pago);
        if (key && metodos[key]) {
          metodos[key].bs += monto_bs;
          metodos[key].usd += monto_usd;
        }
      }
    }

    return metodos;
  }, [movimientosSemanaFiltrados]);

  // 4. Detalle Diario (7 filas Lunes a Domingo)
  const detalleDiario = useMemo(() => {
    return diasSemana.map((d) => {
      const movsDia = movimientosSemanaFiltrados.filter((m) => m.fecha === d.fechaStr);
      let ingBs = 0;
      let ingUSD = 0;
      let gasBs = 0;
      let gasUSD = 0;

      for (const m of movsDia) {
        if (m.categoria === 'Descuento Tardanza') continue;
        const { monto_usd, monto_bs } = calcularMontos(m);
        if (m.tipo === 'venta' || m.tipo === 'ingreso') {
          ingBs += monto_bs;
          ingUSD += monto_usd;
        } else {
          gasBs += monto_bs;
          gasUSD += monto_usd;
        }
      }

      return {
        fecha: d.fechaStr,
        dia: d.nombreDia,
        ingresosBs: ingBs,
        ingresosUSD: ingUSD,
        gastosBs: gasBs,
        gastosUSD: gasUSD,
        balanceBs: ingBs - gasBs,
        balanceUSD: ingUSD - gasUSD,
      };
    });
  }, [diasSemana, movimientosSemanaFiltrados]);

  // 5. Resumen de Gastos por Categoría y Naturaleza
  const resumenCategorias = useMemo(() => {
    const mapa: Record<
      string,
      {
        categoria: CategoriaMovimiento;
        naturaleza: NaturalezaMovimiento;
        pagoMovilBs: number;
        efectivoBs: number;
        puntoDivisaBs: number;
        totalBs: number;
        totalUSD: number;
        itemsCount: number;
      }
    > = {};

    for (const cat of CATEGORIAS_GASTO) {
      mapa[cat.nombre] = {
        categoria: cat.nombre,
        naturaleza: cat.naturaleza,
        pagoMovilBs: 0,
        efectivoBs: 0,
        puntoDivisaBs: 0,
        totalBs: 0,
        totalUSD: 0,
        itemsCount: 0,
      };
    }

    for (const m of movimientosSemanaFiltrados) {
      if ((m.tipo === 'gasto' || m.tipo === 'egreso') && m.categoria !== 'Descuento Tardanza') {
        const { monto_usd, monto_bs } = calcularMontos(m);
        const catNombre = normalizarCategoriaGasto(m.categoria, 'Hielo');

        if (!mapa[catNombre]) {
          mapa[catNombre] = {
            categoria: catNombre as CategoriaMovimiento,
            naturaleza: m.naturaleza,
            pagoMovilBs: 0,
            efectivoBs: 0,
            puntoDivisaBs: 0,
            totalBs: 0,
            totalUSD: 0,
            itemsCount: 0,
          };
        }

        const reg = mapa[catNombre];
        reg.itemsCount += 1;
        reg.totalBs += monto_bs;
        reg.totalUSD += monto_usd;

        const key = normalizarMetodoPago(m.metodo_pago);
        if (key === 'pago_movil') {
          reg.pagoMovilBs += monto_bs;
        } else if (key === 'efectivo_bs') {
          reg.efectivoBs += monto_bs;
        } else {
          reg.puntoDivisaBs += monto_bs;
        }
      }
    }

    return Object.values(mapa).sort((a, b) => b.totalUSD - a.totalUSD);
  }, [movimientosSemanaFiltrados]);

  // Mostrar únicamente categorías con monto mayor a 0
  const categoriasVisibles = useMemo(() => {
    return resumenCategorias.filter((c) => c.totalUSD > 0 || c.totalBs > 0);
  }, [resumenCategorias]);

  const totalGastosItemsCount = useMemo(() => {
    return resumenCategorias.reduce((acc, c) => acc + c.itemsCount, 0);
  }, [resumenCategorias]);

  // 6. Desglose por Naturaleza del Gasto (Gastos vs Personal)
  const desgloseNaturaleza = useMemo(() => {
    const tipos: { key: NaturalezaMovimiento; label: string; matches: (nat: string) => boolean }[] = [
      {
        key: 'Negocio',
        label: 'Gastos',
        matches: (nat) => nat === 'Negocio' || nat === 'Gastos' || nat === 'Créditos / Otros',
      },
      {
        key: 'Personal',
        label: 'Personal',
        matches: (nat) => nat === 'Personal',
      },
    ];

    return tipos.map((t) => {
      let bs = 0;
      let usd = 0;

      for (const m of movimientosSemanaFiltrados) {
        if ((m.tipo === 'gasto' || m.tipo === 'egreso') && t.matches(m.naturaleza || 'Negocio')) {
          const { monto_usd, monto_bs } = calcularMontos(m);
          bs += monto_bs;
          usd += monto_usd;
        }
      }

      const porcGasto = totalGastosUSD > 0 ? (usd / totalGastosUSD) * 100 : 0;
      const impactoIngresos = totalIngresosUSD > 0 ? (usd / totalIngresosUSD) * 100 : 0;

      return {
        naturaleza: t.key,
        label: t.label,
        totalBs: bs,
        totalUSD: usd,
        porcGasto,
        impactoIngresos,
      };
    });
  }, [movimientosSemanaFiltrados, totalGastosUSD, totalIngresosUSD]);

  // 7. Datos Gráficos
  const datosGraficoBarras = useMemo(() => {
    return detalleDiario.map((d) => ({
      dia: d.dia.slice(0, 3),
      Ingresos: parseFloat(d.ingresosUSD.toFixed(2)),
      Gastos: parseFloat(d.gastosUSD.toFixed(2)),
    }));
  }, [detalleDiario]);

  const datosGraficoCircular = useMemo(() => {
    return resumenCategorias
      .filter((c) => c.totalUSD > 0)
      .map((c) => ({
        name: c.categoria,
        value: parseFloat(c.totalUSD.toFixed(2)),
      }));
  }, [resumenCategorias]);

  const COLORES_PIE = [
    '#1E3A3A', // verde oscuro corporativo
    '#10B981', // esmeralda
    '#0D9488', // teal
    '#F59E0B', // ámbar suave
    '#64748B', // gris pizarra
    '#047857', // esmeralda profundo
    '#14B8A6', // teal claro
    '#D97706', // ámbar medio
    '#475569', // gris pizarra oscuro
  ];

  // Navegación Semanas
  const anteriorSemana = () => {
    setFechaSemana((prev) => shiftSemana(prev, -1));
  };

  const siguienteSemana = () => {
    setFechaSemana((prev) => shiftSemana(prev, 1));
  };

  // Exportar Excel nativo (.xlsx) sincronizado con los filtros activos
  const handleExportarExcel = async () => {
    if (exportandoExcel) return;
    try {
      setExportandoExcel(true);

      if (periodo === 'semanal') {
        const comisionesFiltradas =
          filtroPuesto === 'todos'
            ? movimientosComisionSemana
            : movimientosComisionSemana.filter((m) => m.puesto_id === filtroPuesto);

        await generarYDescargarExcel({
          modoPeriodo: 'semanal',
          periodoTexto: rangoTexto,
          nombreArchivo: `Balance_Chicha_Adictiva_${infoSemana.semanaInicio}_al_${infoSemana.semanaFin}.xlsx`,
          nombreFiltroPuesto,
          filtroPuestoId: filtroPuesto,
          tasaBcv: tasaActual,
          movimientosFiltrados: movimientosSemanaFiltrados,
          movimientosComisionPeriodo: comisionesFiltradas,
          puestos,
          cajaDisponible,
          diasSemana: diasSemana.map((d) => ({
            fechaStr: d.fechaStr,
            nombreDia: d.nombreDia,
          })),
        });
      } else {
        const MESES = [
          'Enero',
          'Febrero',
          'Marzo',
          'Abril',
          'Mayo',
          'Junio',
          'Julio',
          'Agosto',
          'Septiembre',
          'Octubre',
          'Noviembre',
          'Diciembre',
        ];
        const mesIdx = fechaMes.getMonth();
        const anoSel = fechaMes.getFullYear();
        const mesNom = MESES[mesIdx];
        const mesTxt = `${mesNom} ${anoSel}`;
        const prefijo = `${anoSel}-${String(mesIdx + 1).padStart(2, '0')}`;

        const base = movimientosHistoricos.length > 0 ? movimientosHistoricos : movimientos;
        const movsMes = base.filter((m) => m.fecha && m.fecha.startsWith(prefijo));
        const movsFiltrados =
          filtroPuesto === 'todos' ? movsMes : movsMes.filter((m) => m.puesto_id === filtroPuesto);

        const comisionesMes = movsFiltrados.filter(
          (m) =>
            m.tipo === 'gasto' &&
            (m.categoria === 'Sueldos / Comisiones' ||
              m.categoria === 'Nómina / Sueldos' ||
              m.categoria === 'Descuento Tardanza')
        );

        await generarYDescargarExcel({
          modoPeriodo: 'mensual',
          periodoTexto: mesTxt,
          nombreArchivo: `Balance_Mensual_${mesNom}_${anoSel}.xlsx`,
          nombreFiltroPuesto,
          filtroPuestoId: filtroPuesto,
          tasaBcv: tasaActual,
          movimientosFiltrados: movsFiltrados,
          movimientosComisionPeriodo: comisionesMes,
          puestos,
          cajaDisponible,
        });
      }
    } catch (err) {
      console.error('Error exportando Excel (.xlsx):', err);
      alert('No se pudo generar el archivo Excel (.xlsx).');
    } finally {
      setExportandoExcel(false);
    }
  };

  // Compartir Imagen con html-to-image y Capacitor Share (APK nativo) / descarga en Web
  const compartirImagen = async () => {
    if (!reportRef.current) return;
    try {
      setCompartiendo(true);

      const dataUrl = await toPng(reportRef.current, {
        quality: 0.95,
        backgroundColor: '#F4F4F5',
        pixelRatio: 2,
      });

      const fileName =
        periodo === 'semanal'
          ? `Balance_ChichaAdictiva_${diasSemana[0].fechaStr}.png`
          : `Balance_Mensual_ChichaAdictiva_${fechaMes.getFullYear()}-${String(fechaMes.getMonth() + 1).padStart(2, '0')}.png`;

      if (Capacitor.isNativePlatform()) {
        const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        const savedFile = await Filesystem.writeFile({
          path: fileName,
          data: base64Data,
          directory: Directory.Cache,
        });

        await Share.share({
          title: 'Balance Financiero - Chicha Adictiva',
          text: `Balance (${periodo === 'semanal' ? rangoTexto : `${fechaMes.getMonth() + 1}/${fechaMes.getFullYear()}`}) · ${nombreFiltroPuesto} — Chicha Adictiva`,
          url: savedFile.uri,
          dialogTitle: 'Compartir Balance',
        });
        return;
      }

      const link = document.createElement('a');
      link.download = fileName;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('Error generando imagen:', err);
      alert('No se pudo generar la imagen del reporte.');
    } finally {
      setCompartiendo(false);
    }
  };

  return (
    <div className="space-y-4 pb-24 pt-2 px-3 sm:px-4 max-w-4xl mx-auto">
      {/* 1. BLOQUE SUPERIOR FIJO: DINERO DISPONIBLE DE LA EMPRESA */}
      <CajaDisponibleCard
        digitalBs={cajaDisponible.digitalBs}
        efectivoBs={cajaDisponible.efectivoBs}
        divisasUsd={cajaDisponible.divisasUsd}
        totalConsolidadoUsd={cajaDisponible.totalConsolidadoUsd}
        totalConsolidadoBs={cajaDisponible.totalConsolidadoBs}
        tasaBcv={tasaActual}
        cargando={cargandoCaja}
        onAbrirSaldoInicial={() => setModalSaldoInicialAbierto(true)}
        onAbrirTransferencia={() => setModalTransferenciaAbierto(true)}
      />

      {/* 2. SELECTOR SEGMENTADO: VISTA SEMANAL | VISTA MENSUAL */}
      <div className="flex items-center justify-center p-1 bg-zinc-200/70 rounded-xl border border-zinc-200 shadow-2xs">
        <button
          type="button"
          onClick={() => setPeriodo('semanal')}
          className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-all cursor-pointer ${
            periodo === 'semanal'
              ? 'bg-white text-[#2C474E] shadow-xs'
              : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <Calendar size={15} />
          <span>Vista Semanal</span>
        </button>
        <button
          type="button"
          onClick={() => setPeriodo('mensual')}
          className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-all cursor-pointer ${
            periodo === 'mensual'
              ? 'bg-white text-[#2C474E] shadow-xs'
              : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <BarChart2 size={15} />
          <span>Vista Mensual / Anual</span>
        </button>
      </div>

      {periodo === 'semanal' ? (
        <>
          {/* 1. SELECTOR DE FILTRO POR PUESTO */}
      {puestos.length > 0 && (
        <div className="flex items-center justify-start gap-2 overflow-x-auto pb-1 scrollbar-none w-full">
          <button
            type="button"
            onClick={() => setFiltroPuesto('todos')}
            className={`px-3 py-1 text-xs rounded-full font-bold transition-colors shrink-0 ${
              filtroPuesto === 'todos'
                ? 'bg-[#2C474E] text-white shadow-xs'
                : 'bg-white border border-[#E4E4E7] text-[#52525B] hover:bg-zinc-100'
            }`}
          >
            Todos los puestos (Consolidado)
          </button>
          {puestos.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setFiltroPuesto(p.id)}
              className={`px-3 py-1 text-xs rounded-full font-bold transition-colors shrink-0 ${
                filtroPuesto === p.id
                  ? 'bg-[#2C474E] text-white shadow-xs'
                  : 'bg-white border border-[#E4E4E7] text-[#52525B] hover:bg-zinc-100'
              }`}
            >
              {p.nombre}
            </button>
          ))}
        </div>
      )}

      {/* 2. Barra de Período Semanal */}
      <div className="bg-white border border-[#E4E4E7] rounded-lg p-2.5 flex items-center justify-between shadow-xs">
        <button
          type="button"
          onClick={anteriorSemana}
          className="min-h-[40px] px-2.5 py-1.5 flex items-center gap-1 text-xs font-semibold text-[#2C474E] hover:bg-zinc-100 rounded active:bg-zinc-200"
        >
          <ChevronLeft size={16} />
          <span className="hidden sm:inline">Semana ant.</span>
        </button>

        <div className="flex items-center gap-2 text-center">
          <Calendar size={16} className="text-[#2C474E] shrink-0" />
          <span className="text-xs sm:text-sm font-bold tracking-wider text-[#18181B] uppercase tabular-nums">
            {rangoTexto}
          </span>
        </div>

        <button
          type="button"
          onClick={siguienteSemana}
          className="min-h-[40px] px-2.5 py-1.5 flex items-center gap-1 text-xs font-semibold text-[#2C474E] hover:bg-zinc-100 rounded active:bg-zinc-200"
        >
          <span className="hidden sm:inline">Semana sig.</span>
          <ChevronRight size={16} />
        </button>
      </div>

      {/* 3. Botones de Acción: Exportar Excel y Compartir Imagen */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleExportarExcel}
          disabled={exportandoExcel}
          className="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold border border-[#E4E4E7] bg-white text-[#18181B] rounded hover:bg-zinc-50 active:bg-zinc-100 flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-60 cursor-pointer"
        >
          {exportandoExcel ? (
            <Loader2 size={15} className="animate-spin text-[#1E3A3A]" />
          ) : (
            <Download size={15} className="text-[#52525B]" />
          )}
          <span>{exportandoExcel ? 'Generando .xlsx...' : 'Exportar Excel (.xlsx)'}</span>
        </button>

        <button
          type="button"
          onClick={compartirImagen}
          disabled={compartiendo}
          className="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold bg-[#2C474E] text-white rounded hover:bg-[#23393e] active:bg-[#1a2b2f] flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-70"
        >
          <Share2 size={15} className="text-[#86EFAC]" />
          <span>{compartiendo ? 'Generando...' : 'Compartir Imagen'}</span>
        </button>
      </div>

      {/* CONTENEDOR REPORTE PARA CAPTURA Y VISUALIZACIÓN */}
      <div ref={reportRef} className="space-y-4 bg-[#F4F4F5] p-0.5 rounded-xl">
        {/* 1. LAS 3 TARJETAS RESUMEN SIEMPRE VISIBLES */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {/* TOTAL INGRESOS */}
          <div className="bg-white border border-emerald-200/80 rounded-2xl p-2.5 sm:p-3.5 text-center shadow-xs flex flex-col justify-between">
            <div>
              <span className="block text-[10px] sm:text-xs font-bold text-[#1E3A3A] uppercase tracking-wider mb-1">
                Ingresos
              </span>
              <span className="block text-sm sm:text-xl font-black text-[#166534] tabular-nums">
                {formatUSD(totalIngresosUSD)}
              </span>
            </div>
            <span className="block text-[10px] sm:text-[11px] text-zinc-400 tabular-nums font-medium mt-1">
              {formatVES(totalIngresosBs)}
            </span>
          </div>

          {/* TOTAL GASTOS (separando Operativos vs Personales) */}
          <div className="bg-white border border-rose-200/80 rounded-2xl p-2.5 sm:p-3.5 text-center shadow-xs flex flex-col justify-between">
            <div>
              <span className="block text-[10px] sm:text-xs font-bold text-[#991B1B] uppercase tracking-wider mb-1">
                Gastos
              </span>
              <span className="block text-sm sm:text-xl font-black text-[#991B1B] tabular-nums">
                {formatUSD(totalGastosUSD)}
              </span>
              <span className="block text-[10px] text-zinc-400 tabular-nums font-medium mt-0.5">
                {formatVES(totalGastosBs)}
              </span>
            </div>
            {/* Separación visual Operativos vs Retiros Personales */}
            <div className="mt-2 pt-1.5 border-t border-zinc-100 flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-2 text-[9px] sm:text-[10px] tabular-nums">
              <span className="text-rose-700 font-semibold">
                Op: {formatUSD(gastosOperativosUSD)}
              </span>
              <span className="hidden sm:inline text-zinc-300">·</span>
              <span className="text-amber-700 font-semibold">
                Pers: {formatUSD(retirosPersonalesUSD)}
              </span>
            </div>
          </div>

          {/* BALANCE NETO */}
          <div
            className={`rounded-2xl p-2.5 sm:p-3.5 text-center shadow-xs border flex flex-col justify-between ${
              balanceNetoUSD >= 0
                ? 'bg-[#ECFDF5]/60 border-emerald-200/80'
                : 'bg-rose-50/70 border-rose-200/80'
            }`}
          >
            <div>
              <span className="block text-[10px] sm:text-xs font-bold uppercase tracking-wider mb-1 text-[#18181B]">
                Balance Neto
              </span>
              <span
                className={`block text-sm sm:text-xl font-black tabular-nums ${
                  balanceNetoUSD >= 0 ? 'text-[#166534]' : 'text-[#991B1B]'
                }`}
              >
                {balanceNetoUSD >= 0 ? '+' : ''}
                {formatUSD(balanceNetoUSD)}
              </span>
            </div>
            <span className="block text-[10px] sm:text-[11px] text-zinc-500 tabular-nums font-medium mt-1">
              {balanceNetoBs >= 0 ? '+' : ''}
              {formatVES(balanceNetoBs)}
            </span>
          </div>
        </div>

        {/* 2. COMISIÓN VENDEDORES POR PUESTO (Tarjetas compactas apiladas 100% responsive) */}
        <div className="bg-white border border-zinc-200/80 rounded-2xl overflow-hidden shadow-xs">
          <div className="bg-[#1E3A3A] text-white px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Store size={15} className="text-[#86EFAC]" />
              <span className="text-xs font-bold uppercase tracking-wider">
                {filtroPuesto === 'todos'
                  ? 'Comisión Vendedores por Puesto'
                  : `Comisión Vendedor — ${nombreFiltroPuesto}`}
              </span>
            </div>
          </div>

          <div className="p-3 space-y-2.5">
            {resumenPorPuesto.items
              .filter((p) => filtroPuesto === 'todos' || p.id === filtroPuesto)
              .map((p) => (
              <div
                key={p.id}
                className="border border-zinc-200/80 rounded-xl p-3 bg-white hover:bg-zinc-50/60 transition-colors space-y-2.5"
              >
                {/* Fila superior: Nombre + badge % a la izquierda, botón completo de acción a la derecha */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs sm:text-sm font-bold text-[#18181B] truncate">
                      {p.nombre}
                    </span>
                    {p.porcentaje > 0 && (
                      <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200/70 px-1.5 py-0.5 rounded-md shrink-0">
                        {p.porcentaje}%
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                    {p.pendienteUsd === 0 && p.comisionUSD > 0 ? (
                      <>
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-[#ECFDF5] text-[#166534] border border-emerald-200/70">
                          <CheckCircle2 size={12} />
                          <span>Saldado</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalPago(p, true)}
                          disabled={liquidandoPuestoId === p.id}
                          className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#1E3A3A] bg-zinc-100 hover:bg-zinc-200 transition-colors cursor-pointer"
                          title="Registrar pago anticipado / adelanto"
                        >
                          + Adelanto
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalTardanza(p)}
                          disabled={guardandoTardanza}
                          className="px-2 py-1 rounded-lg text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 transition-colors cursor-pointer"
                          title="Registrar descuento por tardanza"
                        >
                          - Tardanza
                        </button>
                      </>
                    ) : p.pendienteUsd > 0 && p.id !== 'sin-puesto' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalPago(p, false)}
                          disabled={liquidandoPuestoId === p.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs font-bold bg-[#166534] hover:bg-[#14532d] text-white shadow-xs transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {liquidandoPuestoId === p.id ? (
                            <>
                              <Loader2 size={12} className="animate-spin text-white" />
                              <span>Pagando...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={12} className="text-[#86EFAC]" />
                              <span>
                                {`Pagar (${formatUSD(p.pendienteUsd)})`}
                              </span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalPago(p, true)}
                          disabled={liquidandoPuestoId === p.id}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-[#1E3A3A] bg-zinc-100 hover:bg-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                          title="Registrar monto diferente o adelanto"
                        >
                          + Adelanto
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalTardanza(p)}
                          disabled={guardandoTardanza}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 transition-colors cursor-pointer whitespace-nowrap"
                          title="Registrar descuento por tardanza"
                        >
                          - Tardanza
                        </button>
                      </>
                    ) : p.id !== 'sin-puesto' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalPago(p, true)}
                          disabled={liquidandoPuestoId === p.id}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-[#1E3A3A] bg-zinc-100 hover:bg-zinc-200 transition-colors cursor-pointer"
                          title="Registrar adelanto de comisión"
                        >
                          + Adelanto
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAbrirModalTardanza(p)}
                          disabled={guardandoTardanza}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 transition-colors cursor-pointer"
                          title="Registrar descuento por tardanza"
                        >
                          - Tardanza
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {/* Fila inferior: Grilla de 3 columnas iguales */}
                <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-zinc-100 text-center">
                  <div className="bg-zinc-50/80 rounded-lg py-1.5 px-1">
                    <span className="block text-[10px] text-zinc-400 font-medium">Ventas</span>
                    <span className="block text-xs font-bold text-[#18181B] tabular-nums mt-0.5">
                      {formatUSD(p.totalUSD)}
                    </span>
                  </div>
                  <div className="bg-emerald-50/50 rounded-lg py-1.5 px-1">
                    <span className="block text-[10px] text-[#047857] font-medium">Comisión</span>
                    <span className="block text-xs font-bold text-[#047857] tabular-nums mt-0.5">
                      ({formatUSD(p.comisionUSD)})
                    </span>
                    {p.adelantosUsd > 0 && (
                      <span className="block text-[9px] text-[#166534] font-semibold tabular-nums leading-tight mt-0.5">
                        Adelantos: -{formatUSD(p.adelantosUsd)}
                      </span>
                    )}
                    {p.liquidadoUsd > 0 && (
                      <span className="block text-[9px] text-emerald-700 font-semibold tabular-nums leading-tight mt-0.5">
                        Pagado: -{formatUSD(p.liquidadoUsd)}
                      </span>
                    )}
                    {p.redondeoUsd > 0 && (
                      <span className="block text-[9px] text-[#047857] font-bold tabular-nums leading-tight mt-0.5">
                        Bono redondeo: +{formatUSD(p.redondeoUsd)}
                      </span>
                    )}
                    {p.tardanzasUsd > 0 && (
                      <span className="block text-[9px] text-amber-700 font-semibold tabular-nums leading-tight mt-0.5">
                        Tardanzas: -{formatUSD(p.tardanzasUsd)}
                      </span>
                    )}
                  </div>
                  <div className="bg-zinc-50/80 rounded-lg py-1.5 px-1">
                    <span className="block text-[10px] text-[#1E3A3A] font-medium leading-tight">Neto Negocio</span>
                    <span className="block text-xs font-black text-[#1E3A3A] tabular-nums mt-0.5">
                      {formatUSD(p.netoUSD)}
                    </span>
                  </div>
                </div>
              </div>
            ))}

            {/* Tarjeta de resumen TOTAL (visible solo en vista consolidada) */}
            {filtroPuesto === 'todos' && (
              <div className="border border-zinc-200 bg-zinc-50 rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-[#18181B] uppercase tracking-wide">
                    TOTAL
                  </span>
                  <span className="text-[10px] font-semibold text-zinc-500">
                    Todos los puestos
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-zinc-200/70 text-center">
                  <div className="bg-white rounded-lg py-1.5 px-1 border border-zinc-200/60">
                    <span className="block text-[10px] text-zinc-400 font-medium">Ventas</span>
                    <span className="block text-xs font-bold text-[#18181B] tabular-nums mt-0.5">
                      {formatUSD(resumenPorPuesto.totalVentas)}
                    </span>
                  </div>
                  <div className="bg-white rounded-lg py-1.5 px-1 border border-emerald-200/60">
                    <span className="block text-[10px] text-[#047857] font-medium">Comisión</span>
                    <span className="block text-xs font-bold text-[#047857] tabular-nums mt-0.5">
                      ({formatUSD(resumenPorPuesto.totalComision)})
                    </span>
                    {resumenPorPuesto.totalAdelantos > 0 && (
                      <span className="block text-[9px] text-[#166534] font-semibold tabular-nums leading-tight mt-0.5">
                        Adelantos: -{formatUSD(resumenPorPuesto.totalAdelantos)}
                      </span>
                    )}
                    {resumenPorPuesto.totalLiquidado > 0 && (
                      <span className="block text-[9px] text-emerald-700 font-semibold tabular-nums leading-tight mt-0.5">
                        Pagado: -{formatUSD(resumenPorPuesto.totalLiquidado)}
                      </span>
                    )}
                    {resumenPorPuesto.totalRedondeo > 0 && (
                      <span className="block text-[9px] text-[#047857] font-bold tabular-nums leading-tight mt-0.5">
                        Bono redondeo: +{formatUSD(resumenPorPuesto.totalRedondeo)}
                      </span>
                    )}
                    {resumenPorPuesto.totalTardanzas > 0 && (
                      <span className="block text-[9px] text-amber-700 font-semibold tabular-nums leading-tight mt-0.5">
                        Tardanzas: -{formatUSD(resumenPorPuesto.totalTardanzas)}
                      </span>
                    )}
                  </div>
                  <div className="bg-white rounded-lg py-1.5 px-1 border border-zinc-200/60">
                    <span className="block text-[10px] text-[#1E3A3A] font-medium leading-tight">Neto Negocio</span>
                    <span className="block text-xs font-black text-[#1E3A3A] tabular-nums mt-0.5">
                      {formatUSD(resumenPorPuesto.totalNeto)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 3. VENTAS POR MÉTODO DE PAGO (2 columnas compactas) */}
        <div className="bg-white border border-zinc-200/80 rounded-2xl p-4 shadow-xs">
          <span className="block text-xs font-bold text-[#18181B] uppercase tracking-wider mb-3">
            Ventas por Método de Pago
          </span>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-3 border border-zinc-100 rounded-xl bg-zinc-50/70">
              <span className="block text-[11px] font-semibold text-zinc-500">Pago Móvil</span>
              <span className="block text-sm font-bold text-[#166534] tabular-nums mt-0.5">
                {formatUSD(ingresosPorMetodo.pago_movil.usd)}
              </span>
              <span className="block text-[10px] text-zinc-400 tabular-nums mt-0.5">
                {formatVES(ingresosPorMetodo.pago_movil.bs)}
              </span>
            </div>

            <div className="p-3 border border-zinc-100 rounded-xl bg-zinc-50/70">
              <span className="block text-[11px] font-semibold text-zinc-500">Punto de Venta</span>
              <span className="block text-sm font-bold text-[#166534] tabular-nums mt-0.5">
                {formatUSD(ingresosPorMetodo.punto_venta.usd)}
              </span>
              <span className="block text-[10px] text-zinc-400 tabular-nums mt-0.5">
                {formatVES(ingresosPorMetodo.punto_venta.bs)}
              </span>
            </div>

            <div className="p-3 border border-zinc-100 rounded-xl bg-zinc-50/70">
              <span className="block text-[11px] font-semibold text-zinc-500">Efectivo Bs</span>
              <span className="block text-sm font-bold text-[#166534] tabular-nums mt-0.5">
                {formatUSD(ingresosPorMetodo.efectivo_bs.usd)}
              </span>
              <span className="block text-[10px] text-zinc-400 tabular-nums mt-0.5">
                {formatVES(ingresosPorMetodo.efectivo_bs.bs)}
              </span>
            </div>

            <div className="p-3 border border-zinc-100 rounded-xl bg-zinc-50/70">
              <span className="block text-[11px] font-semibold text-zinc-500">Divisas ($)</span>
              <span className="block text-sm font-bold text-[#166534] tabular-nums mt-0.5">
                {formatUSD(ingresosPorMetodo.divisa.usd)}
              </span>
              <span className="block text-[10px] text-zinc-400 tabular-nums mt-0.5">
                {formatVES(ingresosPorMetodo.divisa.bs)}
              </span>
            </div>
          </div>
        </div>

        {/* 4. ACORDEÓN 1: DETALLE DIARIO (Lunes a Domingo) */}
        <div className="bg-white border border-zinc-200/80 rounded-2xl overflow-hidden shadow-xs">
          <button
            type="button"
            onClick={() => setDetalleDiarioAbierto((prev) => !prev)}
            className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-zinc-50/80 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <Calendar size={15} className="text-[#1E3A3A]" />
              <span className="text-xs sm:text-sm font-bold text-[#18181B]">
                Detalle Diario
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <span
                className={`text-xs font-bold tabular-nums ${
                  balanceNetoUSD >= 0 ? 'text-[#166534]' : 'text-[#991B1B]'
                }`}
              >
                {balanceNetoUSD >= 0 ? '+' : ''}
                {formatUSD(balanceNetoUSD)}
              </span>
              {detalleDiarioAbierto ? (
                <ChevronUp size={16} className="text-zinc-400" />
              ) : (
                <ChevronDown size={16} className="text-zinc-400" />
              )}
            </div>
          </button>

          {detalleDiarioAbierto && (
            <div className="border-t border-zinc-100">
              <table className="w-full table-fixed text-xs text-left">
                <thead>
                  <tr className="bg-zinc-50/80 border-b border-zinc-100 text-zinc-500 font-semibold">
                    <th className="py-2.5 px-2.5 w-[22%]">Día</th>
                    <th className="py-2.5 px-2 text-right text-[#166534] w-[26%]">Ingresos</th>
                    <th className="py-2.5 px-2 text-right text-[#991B1B] w-[26%]">Gastos</th>
                    <th className="py-2.5 px-2.5 text-right font-bold w-[26%]">Neto</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {detalleDiario.map((d) => {
                    const netoBs = d.ingresosBs - d.gastosBs;
                    return (
                      <tr key={d.fecha} className="hover:bg-zinc-50/60 transition-colors">
                        <td className="py-2.5 px-2.5 font-semibold text-[#18181B]">
                          <span className="block truncate">{d.dia}</span>
                          <span className="block text-[10px] font-normal text-slate-400">
                            {d.fecha.slice(5)}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums">
                          <div className="font-bold text-[#166534]">
                            {formatUSD(d.ingresosUSD)}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {formatNumber(d.ingresosBs)} Bs
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums">
                          <div className="font-bold text-[#991B1B]">
                            {formatUSD(d.gastosUSD)}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {formatNumber(d.gastosBs)} Bs
                          </div>
                        </td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums">
                          <div
                            className={`font-bold ${
                              d.balanceUSD >= 0 ? 'text-[#166534]' : 'text-[#991B1B]'
                            }`}
                          >
                            {d.balanceUSD >= 0 ? '+' : ''}
                            {formatUSD(d.balanceUSD)}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {netoBs >= 0 ? '+' : ''}
                            {formatNumber(netoBs)} Bs
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-zinc-50 font-bold border-t border-zinc-200 text-[#18181B]">
                    <td className="py-2.5 px-2.5">TOTAL</td>
                    <td className="py-2.5 px-2 text-right tabular-nums">
                      <div className="text-[#166534]">{formatUSD(totalIngresosUSD)}</div>
                      <div className="text-[10px] text-slate-400 font-normal truncate">
                        {formatNumber(totalIngresosBs)} Bs
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums">
                      <div className="text-[#991B1B]">{formatUSD(totalGastosUSD)}</div>
                      <div className="text-[10px] text-slate-400 font-normal truncate">
                        {formatNumber(totalGastosBs)} Bs
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums">
                      <div
                        className={`font-black ${
                          balanceNetoUSD >= 0 ? 'text-[#166534]' : 'text-[#991B1B]'
                        }`}
                      >
                        {balanceNetoUSD >= 0 ? '+' : ''}
                        {formatUSD(balanceNetoUSD)}
                      </div>
                      <div className="text-[10px] text-slate-400 font-normal truncate">
                        {totalIngresosBs - totalGastosBs >= 0 ? '+' : ''}
                        {formatNumber(totalIngresosBs - totalGastosBs)} Bs
                      </div>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* 5. ACORDEÓN 2: GASTOS POR CATEGORÍA (solo categorías con monto > 0) */}
        <div className="bg-white border border-zinc-200/80 rounded-2xl overflow-hidden shadow-xs">
          <button
            type="button"
            onClick={() => setCategoriasAbierto((prev) => !prev)}
            className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-zinc-50/80 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <TrendingDown size={15} className="text-[#991B1B]" />
              <span className="text-xs sm:text-sm font-bold text-[#18181B]">
                Gastos por Categoría
              </span>
              <span className="text-[10px] font-semibold text-zinc-400 bg-zinc-100 px-1.5 py-0.5 rounded-full">
                {categoriasVisibles.length}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-bold tabular-nums text-[#991B1B]">
                {formatUSD(totalGastosUSD)}
              </span>
              {categoriasAbierto ? (
                <ChevronUp size={16} className="text-zinc-400" />
              ) : (
                <ChevronDown size={16} className="text-zinc-400" />
              )}
            </div>
          </button>

          {categoriasAbierto && (
            <div className="border-t border-zinc-100">
              {categoriasVisibles.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-400">
                  No hay gastos registrados en esta semana.
                </div>
              ) : (
                <div className="divide-y divide-zinc-100">
                  {categoriasVisibles.map((c) => {
                    const pct = totalGastosUSD > 0 ? (c.totalUSD / totalGastosUSD) * 100 : 0;
                    return (
                      <div
                        key={c.categoria}
                        className="px-4 py-3 flex justify-between items-center gap-3 hover:bg-zinc-50/60 transition-colors"
                      >
                        <div className="min-w-0 flex-1 flex flex-col items-start gap-1">
                          <span className="text-xs sm:text-sm font-semibold text-[#18181B] leading-snug">
                            {c.categoria}
                          </span>
                          <BadgeNaturaleza naturaleza={c.naturaleza} tipo="gasto" />
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs sm:text-sm font-bold text-[#991B1B] tabular-nums">
                            {formatUSD(c.totalUSD)}{' '}
                            <span className="text-[11px] font-semibold text-zinc-400">
                              ({formatPorcentaje(pct)})
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-500 tabular-nums mt-0.5">
                            {formatNumber(c.totalBs)} Bs
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  <div className="px-4 py-3 bg-zinc-50 flex justify-between items-center gap-3 border-t border-zinc-200">
                    <div>
                      <span className="text-xs font-black text-[#18181B] uppercase">TOTAL</span>
                      <span className="block text-[10px] text-zinc-400 font-medium">
                        {totalGastosItemsCount} movs
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs sm:text-sm font-black text-[#991B1B] tabular-nums">
                        {formatUSD(totalGastosUSD)}{' '}
                        <span className="text-[11px] font-semibold text-zinc-500">(100.0%)</span>
                      </div>
                      <div className="text-[11px] font-semibold text-zinc-600 tabular-nums mt-0.5">
                        {formatNumber(totalGastosBs)} Bs
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 6. ACORDEÓN 3: GRÁFICOS */}
        <div className="bg-white border border-zinc-200/80 rounded-2xl overflow-hidden shadow-xs">
          <button
            type="button"
            onClick={() => setGraficosAbierto((prev) => !prev)}
            className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-zinc-50/80 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <PieIcon size={15} className="text-[#1E3A3A]" />
              <span className="text-xs sm:text-sm font-bold text-[#18181B]">
                Gráficos y Distribución
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] font-medium text-zinc-400">
                Barras y Dona
              </span>
              {graficosAbierto ? (
                <ChevronUp size={16} className="text-zinc-400" />
              ) : (
                <ChevronDown size={16} className="text-zinc-400" />
              )}
            </div>
          </button>

          {graficosAbierto && (
            <div className="p-3.5 border-t border-zinc-100 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Gráfico 1: Barras agrupadas Ingresos vs Gastos Diarios ($ USD) */}
              <div className="border border-zinc-100 rounded-xl p-3 bg-zinc-50/40">
                <div className="flex items-center gap-1.5 mb-2 pb-1.5 border-b border-zinc-100">
                  <BarChart2 size={14} className="text-[#1E3A3A]" />
                  <span className="text-xs font-bold text-[#18181B]">
                    Ingresos vs Gastos Diarios ($ USD)
                  </span>
                </div>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={datosGraficoBarras} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E4E4E7" />
                      <XAxis dataKey="dia" tick={{ fontSize: 11, fill: '#52525B' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#52525B' }} />
                      <Tooltip
                        formatter={(val: any) => [`$${formatNumber(Number(val))}`, '']}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#E4E4E7',
                          fontSize: '11px',
                          borderRadius: '8px',
                        }}
                      />
                      <Legend
                        wrapperStyle={{ fontSize: '11px', paddingTop: '6px' }}
                        iconType="rect"
                      />
                      <Bar dataKey="Ingresos" fill="#1E3A3A" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="Gastos" fill="#B91C1C" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Gráfico 2: Circular Dona Distribución de Gastos por Categoría */}
              <div className="border border-zinc-100 rounded-xl p-3 bg-zinc-50/40">
                <div className="flex items-center gap-1.5 mb-2 pb-1.5 border-b border-zinc-100">
                  <PieIcon size={14} className="text-[#1E3A3A]" />
                  <span className="text-xs font-bold text-[#18181B]">
                    Distribución de Gastos por Categoría
                  </span>
                </div>
                {datosGraficoCircular.length === 0 ? (
                  <div className="h-56 flex items-center justify-center text-xs text-zinc-400">
                    No hay gastos registrados en esta semana.
                  </div>
                ) : (
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart margin={{ top: 0, right: 0, left: 0, bottom: 0 }}>
                        <Pie
                          data={datosGraficoCircular}
                          cx="50%"
                          cy="45%"
                          innerRadius={40}
                          outerRadius={70}
                          paddingAngle={2}
                          dataKey="value"
                        >
                          {datosGraficoCircular.map((_, index) => (
                            <Cell
                              key={`cell-${index}`}
                              fill={COLORES_PIE[index % COLORES_PIE.length]}
                            />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(val: any) => [`$${formatNumber(Number(val))}`, '']}
                          contentStyle={{
                            backgroundColor: '#FFFFFF',
                            borderColor: '#E4E4E7',
                            fontSize: '11px',
                            borderRadius: '8px',
                          }}
                        />
                        <Legend
                          wrapperStyle={{
                            fontSize: '10px',
                            lineHeight: '14px',
                            maxHeight: '48px',
                            overflowY: 'auto',
                          }}
                          iconType="circle"
                          iconSize={8}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
        </>
      ) : (
        <>
          {/* BOTONES DE ACCIÓN: EXPORTAR EXCEL Y COMPARTIR IMAGEN */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportarExcel}
              disabled={exportandoExcel}
              className="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold border border-[#E4E4E7] bg-white text-[#18181B] rounded-lg hover:bg-zinc-50 active:bg-zinc-100 flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-60 cursor-pointer"
            >
              {exportandoExcel ? (
                <Loader2 size={15} className="animate-spin text-[#1E3A3A]" />
              ) : (
                <Download size={15} className="text-[#52525B]" />
              )}
              <span>{exportandoExcel ? 'Generando .xlsx...' : 'Exportar Excel (.xlsx)'}</span>
            </button>

            <button
              type="button"
              onClick={compartirImagen}
              disabled={compartiendo}
              className="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold bg-[#2C474E] text-white rounded-lg hover:bg-[#23393e] active:bg-[#1a2b2f] flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-70 cursor-pointer"
            >
              <Share2 size={15} className="text-[#86EFAC]" />
              <span>{compartiendo ? 'Generando...' : 'Compartir Imagen'}</span>
            </button>
          </div>

          {/* CONTENEDOR REPORTE MENSUAL ref={reportRef} */}
          <div ref={reportRef} className="space-y-4 bg-[#F4F4F5] p-1 rounded-md">
            <ResumenMensualView
              fechaMes={fechaMes}
              onMesChange={setFechaMes}
              movimientos={movimientosHistoricos.length > 0 ? movimientosHistoricos : movimientos}
              filtroPuesto={filtroPuesto}
              onFiltroPuestoChange={setFiltroPuesto}
              puestos={puestos}
              tasaActual={tasaActual}
            />
          </div>
        </>
      )}

      {/* MODALES DE CAJA */}
      <ModalSaldoInicial
        isOpen={modalSaldoInicialAbierto}
        onClose={() => setModalSaldoInicialAbierto(false)}
        saldosActuales={saldosIniciales}
        onGuardadoExitoso={cargarDatosCajaYMovimientos}
      />

      <ModalTransferenciaCaja
        isOpen={modalTransferenciaAbierto}
        onClose={() => setModalTransferenciaAbierto(false)}
        tasaBcv={tasaActual}
        transferencias={transferencias}
        onActualizarDatos={cargarDatosCajaYMovimientos}
      />

      {/* MODAL DE CONFIRMACIÓN: PAGO DE COMISIONES EN BOLÍVARES AL CAMBIO DEL DÍA */}
      {pagoModalData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-zinc-200 w-full max-w-md overflow-hidden">
            {/* Encabezado */}
            <div className="bg-[#2C474E] text-white p-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-[#86EFAC]/20 rounded-lg text-[#86EFAC]">
                  <CheckCircle2 size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold leading-tight">
                    {pagoModalData.yaPagadoUSD > 0 ? 'Pagar Saldo / Adelanto de Comisión' : 'Pagar Comisión Semanal'}
                  </h3>
                  <p className="text-[11px] text-zinc-300">
                    {pagoModalData.puestoNombre} • {rangoTexto} (Lun - Dom)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPagoModalData(null)}
                className="p-1 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Contenido */}
            <div className="p-4 sm:p-5 space-y-4">
              {/* Cifra acumulada o saldo de referencia en USD (No editable) */}
              <div className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-semibold text-zinc-500 block">
                    Comisión Generada ({pagoModalData.comisionPorcentaje}%):
                  </span>
                  <span className="text-[10px] text-zinc-500 block">
                    Total: {formatUSD(pagoModalData.comisionTotalUSD)} • Ya pagado: {formatUSD(pagoModalData.yaPagadoUSD)}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-zinc-400 uppercase font-semibold block">Comisión Neta Pendiente</span>
                  <div className="text-lg sm:text-xl font-black font-mono text-[#047857] tabular-nums">
                    {formatUSD(pagoModalData.comisionUSD)}
                  </div>
                </div>
              </div>

              {/* Campo editable: Monto Final a Pagar ($ USD) + Botón Redondear */}
              {(() => {
                const saldoPend = pagoModalData.comisionUSD;
                const montoRedondeado = Math.ceil(saldoPend);
                const puedeRedondear = saldoPend > 0 && montoRedondeado > saldoPend;
                const montoFinalVal = parseFloat(montoUSDInput.replace(',', '.')) || 0;
                const bonoRedondeo =
                  saldoPend > 0 ? Math.max(0, Math.round((montoFinalVal - saldoPend) * 100) / 100) : 0;

                return (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                      <label className="text-xs font-bold text-[#18181B]">
                        Monto Final a Pagar ($ USD):
                      </label>
                      <div className="flex items-center gap-2">
                        {saldoPend > 0 && Math.abs(montoFinalVal - saldoPend) > 0.005 && (
                          <button
                            type="button"
                            onClick={() => setMontoUSDInput(String(saldoPend))}
                            className="text-[11px] text-zinc-500 hover:text-zinc-800 hover:underline font-semibold cursor-pointer"
                          >
                            Exacto: {formatUSD(saldoPend)}
                          </button>
                        )}
                        {puedeRedondear && (
                          <button
                            type="button"
                            onClick={() => setMontoUSDInput(montoRedondeado.toFixed(2))}
                            className="px-2 py-0.5 text-[11px] font-bold text-[#047857] bg-[#ECFDF5] hover:bg-[#D1FAE5] border border-[#A7F3D0] rounded-md transition-colors cursor-pointer"
                          >
                            Redondear a ${montoRedondeado}.00
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type="number"
                        step="any"
                        value={montoUSDInput}
                        onChange={(e) => setMontoUSDInput(e.target.value)}
                        placeholder="0.00"
                        className="w-full p-2.5 text-sm font-mono font-bold border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-[#2C474E] focus:outline-none"
                        autoFocus
                      />
                      <span className="absolute right-3 top-2.5 text-xs text-zinc-400 font-bold pointer-events-none">
                        USD
                      </span>
                    </div>
                    {bonoRedondeo > 0 ? (
                      <span className="inline-block mt-1.5 px-2 py-0.5 text-[11px] font-semibold text-[#166534] bg-[#ECFDF5] border border-[#BBF7D0] rounded-md">
                        Incluye ajuste/redondeo de +{formatUSD(bonoRedondeo)}
                      </span>
                    ) : (
                      <span className="text-[10px] text-zinc-400 mt-0.5 block">
                        Podés liquidar el saldo exacto, redondear hacia arriba o ingresar un adelanto.
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Toggle Modo: Pago Único vs Dividir en Pago Mixto */}
              <div className="flex items-center justify-between p-1 bg-zinc-100 rounded-xl border border-zinc-200">
                <button
                  type="button"
                  onClick={() => setModoPagoComision('unico')}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    modoPagoComision === 'unico'
                      ? 'bg-white text-[#18181B] shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  Pago Único
                </button>
                <button
                  type="button"
                  onClick={() => setModoPagoComision('mixto')}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    modoPagoComision === 'mixto'
                      ? 'bg-[#2C474E] text-white shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <Layers size={13} className={modoPagoComision === 'mixto' ? 'text-[#86EFAC]' : 'text-zinc-400'} />
                  <span>Dividir en Pago Mixto</span>
                </button>
              </div>

              {/* Tasa BCV del día de pago */}
              <div>
                <label className="block text-xs font-bold text-[#18181B] mb-1.5">
                  Tasa BCV del día de pago (Bs/$):
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    value={tasaPagoComision}
                    onChange={(e) => setTasaPagoComision(e.target.value)}
                    placeholder="0.00"
                    className="w-full p-2.5 text-sm font-mono font-bold border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-[#2C474E] focus:outline-none"
                  />
                  <span className="absolute right-3 top-2.5 text-xs text-zinc-400 font-bold pointer-events-none">
                    Bs/$
                  </span>
                </div>
                <span className="text-[10px] text-zinc-400 mt-0.5 block">
                  Tasa oficial hoy: {formatNumber(tasaActual)} Bs/$. Editable si aplica otra tasa para el pago.
                </span>
              </div>

              {modoPagoComision === 'unico' ? (
                <>
                  {/* Selector de Método de Pago en Bolívares */}
                  <div>
                    <label className="block text-xs font-bold text-[#18181B] mb-1.5">
                      Método de pago en Bolívares:
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMetodoPagoComision('pago_movil')}
                        className={`p-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          metodoPagoComision === 'pago_movil'
                            ? 'bg-[#2C474E] text-white border-[#2C474E] shadow-xs'
                            : 'bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100'
                        }`}
                      >
                        <Smartphone size={15} />
                        <span>Pago Móvil</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMetodoPagoComision('efectivo_bs')}
                        className={`p-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          metodoPagoComision === 'efectivo_bs'
                            ? 'bg-[#2C474E] text-white border-[#2C474E] shadow-xs'
                            : 'bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100'
                        }`}
                      >
                        <Banknote size={15} />
                        <span>Efectivo</span>
                      </button>
                    </div>
                  </div>

                  {/* Monto exacto a transferir en Bolívares */}
                  <div className="p-3.5 bg-[#ECFDF5] border border-[#A7F3D0] rounded-xl text-center">
                    <span className="text-xs font-bold text-[#065F46] block uppercase tracking-wider mb-0.5">
                      Monto exacto a transferir en Bolívares:
                    </span>
                    <div className="text-2xl sm:text-3xl font-black font-mono text-[#166534] tabular-nums">
                      {formatVES(
                        Math.round(
                          ((parseFloat(montoUSDInput) || 0) * (parseFloat(tasaPagoComision) || tasaActual || 100)) * 100
                        ) / 100
                      )}
                    </div>
                    <span className="text-[10px] text-[#059669] font-medium block mt-0.5">
                      ({formatUSD(parseFloat(montoUSDInput) || 0)} × {formatNumber(parseFloat(tasaPagoComision) || tasaActual || 100)} Bs/$)
                    </span>
                  </div>
                </>
              ) : (
                /* MODO PAGO MIXTO */
                <div className="space-y-3 p-3.5 bg-zinc-50 border border-zinc-200 rounded-xl">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#18181B] flex items-center gap-1.5">
                      <Layers size={14} className="text-[#2C474E]" />
                      <span>Distribución por Bolsillo</span>
                    </label>
                    <span className="text-[10px] text-zinc-500">
                      Ingresá los montos a transferir
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {/* Pago Móvil (Bs) */}
                    <div className="bg-white p-2.5 rounded-lg border border-zinc-200 shadow-2xs">
                      <label className="block text-[11px] font-bold text-zinc-600 mb-1 flex items-center gap-1">
                        <Smartphone size={13} className="text-[#1E3A3A] shrink-0" />
                        <span className="truncate">Pago Móvil (Bs)</span>
                      </label>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-400">
                          Bs.
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={comisionPagoMovilBs}
                          onChange={(e) => setComisionPagoMovilBs(limpiarInputDecimal(e.target.value))}
                          placeholder="0.00"
                          className="w-full pl-8 pr-2 py-1.5 text-xs sm:text-sm font-bold font-mono border border-zinc-200 rounded bg-[#FAFAFA] text-[#18181B] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2C474E] tabular-nums"
                        />
                      </div>
                    </div>

                    {/* Efectivo (Bs) */}
                    <div className="bg-white p-2.5 rounded-lg border border-zinc-200 shadow-2xs">
                      <label className="block text-[11px] font-bold text-zinc-600 mb-1 flex items-center gap-1">
                        <Banknote size={13} className="text-emerald-600 shrink-0" />
                        <span className="truncate">Efectivo (Bs)</span>
                      </label>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-400">
                          Bs.
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={comisionEfectivoBs}
                          onChange={(e) => setComisionEfectivoBs(limpiarInputDecimal(e.target.value))}
                          placeholder="0.00"
                          className="w-full pl-8 pr-2 py-1.5 text-xs sm:text-sm font-bold font-mono border border-zinc-200 rounded bg-[#FAFAFA] text-[#18181B] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2C474E] tabular-nums"
                        />
                      </div>
                    </div>

                    {/* Divisas ($ USD) */}
                    <div className="bg-white p-2.5 rounded-lg border border-zinc-200 shadow-2xs">
                      <label className="block text-[11px] font-bold text-zinc-600 mb-1 flex items-center gap-1">
                        <DollarSign size={13} className="text-amber-600 shrink-0" />
                        <span className="truncate">Divisas ($ USD)</span>
                      </label>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-400">
                          $
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={comisionDivisasUSD}
                          onChange={(e) => setComisionDivisasUSD(limpiarInputDecimal(e.target.value))}
                          placeholder="0.00"
                          className="w-full pl-6 pr-2 py-1.5 text-xs sm:text-sm font-bold font-mono border border-zinc-200 rounded bg-[#FAFAFA] text-[#18181B] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2C474E] tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Resumen en vivo: Total Combinado + Validación contra Monto Final */}
                  {(() => {
                    const montoObjetivo = parseFloat(montoUSDInput.replace(',', '.')) || 0;
                    const diff = Math.round((totalComisionMixtoUSD - montoObjetivo) * 100) / 100;
                    const coincide = montoObjetivo > 0 && Math.abs(diff) <= 0.02;

                    return (
                      <div className={`bg-white border rounded-xl px-3.5 py-2.5 space-y-1 ${coincide ? 'border-emerald-300' : 'border-amber-200'}`}>
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="text-[11px] font-bold text-zinc-600 uppercase tracking-wider block">
                              Total Pago Combinado
                            </span>
                            <span className="text-[10px] text-zinc-400 font-medium">
                              Tasa BCV: {formatNumber(tasaComisionNum)} Bs/$
                            </span>
                          </div>
                          <div className="text-right">
                            <div className="text-base sm:text-lg font-black font-mono text-[#047857] tabular-nums">
                              {formatUSD(totalComisionMixtoUSD)}
                            </div>
                            <div className="text-xs font-semibold text-zinc-500 tabular-nums">
                              ≈ {formatVES(totalComisionMixtoBs)}
                            </div>
                          </div>
                        </div>
                        {montoObjetivo > 0 && (
                          <div className={`text-[10px] font-bold pt-1 border-t border-zinc-100 ${coincide ? 'text-[#047857]' : 'text-amber-700'}`}>
                            {coincide
                              ? `✓ Coincide con el Monto Final a Pagar (${formatUSD(montoObjetivo)})`
                              : diff < 0
                              ? `Faltan ${formatUSD(Math.abs(diff))} para completar ${formatUSD(montoObjetivo)}`
                              : `Excede por ${formatUSD(diff)} el Monto Final (${formatUSD(montoObjetivo)})`}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-zinc-50 border-t border-zinc-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPagoModalData(null)}
                disabled={liquidandoPuestoId !== null}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmarPago}
                disabled={liquidandoPuestoId !== null}
                className="px-4 py-2 text-xs font-bold bg-[#166534] hover:bg-[#14532d] active:bg-[#0f3d21] text-white rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50 shadow-xs cursor-pointer"
              >
                {liquidandoPuestoId ? (
                  <>
                    <Loader2 size={14} className="animate-spin text-white" />
                    <span>Procesando pago...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={14} className="text-[#86EFAC]" />
                    <span>
                      {modoPagoComision === 'mixto'
                        ? totalComisionMixtoUSD > 0
                          ? `Confirmar Pago Mixto (${formatUSD(totalComisionMixtoUSD)})`
                          : 'Confirmar Pago Mixto'
                        : (parseFloat(montoUSDInput) || 0) > 0
                        ? `Confirmar Pago (${formatUSD(parseFloat(montoUSDInput) || 0)})`
                        : 'Confirmar y Guardar Pago'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL RÁPIDO: DESCUENTO POR TARDANZA (sin afectar dinero en caja) */}
      {tardanzaModalData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-zinc-200 w-full max-w-md overflow-hidden">
            {/* Cabecera */}
            <div className="bg-amber-600 text-white p-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-white/20 rounded-lg text-white">
                  <Clock size={18} />
                </div>
                <div>
                  <h2 className="text-sm font-bold leading-tight">
                    Descuento por Tardanza
                  </h2>
                  <p className="text-[11px] text-amber-100 font-medium">
                    Puesto: {tardanzaModalData.puestoNombre} (no afecta caja)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !guardandoTardanza && setTardanzaModalData(null)}
                className="p-1 rounded-lg text-amber-100 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Contenido */}
            <div className="p-4 sm:p-5 space-y-4">
              {/* Fecha + Tasa BCV */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#18181B] mb-1">
                    Fecha de tardanza:
                  </label>
                  <input
                    type="date"
                    value={tardanzaFecha}
                    onChange={(e) => setTardanzaFecha(e.target.value)}
                    className="w-full p-2 text-xs font-semibold border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-[#18181B]">
                      Tasa BCV (Bs/$):
                    </label>
                    {buscandoTasaTardanza && (
                      <Loader2 size={11} className="animate-spin text-amber-600" />
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={tardanzaTasa}
                    onChange={(e) => setTardanzaTasa(limpiarInputDecimal(e.target.value))}
                    className="w-full p-2 text-xs font-mono font-bold border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Botones rápidos en USD */}
              <div>
                <label className="block text-xs font-bold text-[#18181B] mb-1.5">
                  Monto a descontar ($ USD):
                </label>
                <div className="grid grid-cols-4 gap-2 mb-2">
                  {['1.00', '1.50', '2.00', '3.00'].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setTardanzaMontoUSD(val)}
                      className={`py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                        tardanzaMontoUSD === val
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                      }`}
                    >
                      ${val}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs text-zinc-400 font-bold pointer-events-none">
                    $
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={tardanzaMontoUSD}
                    onChange={(e) => setTardanzaMontoUSD(limpiarInputDecimal(e.target.value))}
                    placeholder="0.00"
                    className="w-full pl-7 pr-24 py-2 text-sm font-mono font-bold border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                  <span className="absolute right-3 top-2.5 text-[11px] font-mono font-semibold text-zinc-500 pointer-events-none">
                    ≈ {formatVES((parseFloat(tardanzaMontoUSD.replace(',', '.')) || 0) * (parseFloat(tardanzaTasa.replace(',', '.')) || tasaActual || 100))}
                  </span>
                </div>
              </div>

              {/* Motivo / Minutos */}
              <div>
                <label className="block text-xs font-bold text-[#18181B] mb-1">
                  Motivo / Minutos de retraso:
                </label>
                <input
                  type="text"
                  value={tardanzaMotivo}
                  onChange={(e) => setTardanzaMotivo(e.target.value)}
                  placeholder="Ej: Llegó 25 min tarde"
                  className="w-full p-2.5 text-xs border border-zinc-300 rounded-lg bg-white text-[#18181B] focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="p-4 bg-zinc-50 border-t border-zinc-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setTardanzaModalData(null)}
                disabled={guardandoTardanza}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmarTardanza}
                disabled={guardandoTardanza}
                className="px-4 py-2 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50 shadow-xs cursor-pointer"
              >
                {guardandoTardanza ? (
                  <>
                    <Loader2 size={14} className="animate-spin text-white" />
                    <span>Guardando...</span>
                  </>
                ) : (
                  <>
                    <Clock size={14} />
                    <span>Aplicar Descuento</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
