import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { cancelReservation, createBlockedSlot, createFeedback, createManualReservation, createReleasedSlot, createReservation, deleteBlockedSlot, deleteFeedback, deleteReleasedSlot, deleteReservationById, findConflictingReservations, getBlockedSlotsForDate, getBlockedSlotsForRange, getFeedbacks, getReleasedSlotsForDate, getReleasedSlotsForRange, getReservationsByWhatsapp, getReservationsForDate, getReservationsForRange, savePushSubscription } from "./db";
import { PUSH_PUBLIC_KEY, sendPushToAll } from "./push";

const serviceIds = ["corte", "cronograma-capilar", "hidratacao-escova", "coloracao", "moreno-iluminado", "loiro-iluminado", "argiloterapia-capilar", "loiro", "botox-capilar", "selagem-organica", "escova", "loiros", "moreno", "selagem", "argiloterapia", "cronograma"] as const;
const serviceNames: Record<string, string> = { corte: "Corte", "cronograma-capilar": "Cronograma capilar", "hidratacao-escova": "Hidratação + escova", coloracao: "Coloração", "moreno-iluminado": "Moreno iluminado", "loiro-iluminado": "Loiro iluminado", "argiloterapia-capilar": "Argiloterapia", loiro: "Loiro", "botox-capilar": "Botox capilar", "selagem-organica": "Selagem orgânica", escova: "Escova", loiros: "Loiros", moreno: "Moreno iluminado", selagem: "Selagem", argiloterapia: "Argiloterapia", cronograma: "Cronograma capilar" };
const amandaServices = ["corte", "cronograma-capilar", "hidratacao-escova", "coloracao", "moreno-iluminado", "loiro-iluminado", "argiloterapia-capilar", "loiro", "botox-capilar", "selagem-organica"] as const;
const biancaServices = ["hidratacao-escova", "botox-capilar", "selagem-organica", "escova"] as const;
const managementCode = z.string().min(1).max(256);
const resolveManagementAccess = (ctx: { managementMasterCode?: string; managementBiancaCode?: string }, code: string): "amanda" | "bianca" | undefined => {
  if (ctx.managementMasterCode && code === ctx.managementMasterCode) return "amanda";
  if (ctx.managementBiancaCode && code === ctx.managementBiancaCode) return "bianca";
  return undefined;
};
const requireManagementAccess = (ctx: { managementMasterCode?: string; managementBiancaCode?: string }, code: string): "amanda" | "bianca" => {
  const professionalId = resolveManagementAccess(ctx, code);
  if (!professionalId) throw new TRPCError({ code: "UNAUTHORIZED", message: "Código de acesso inválido ou não configurado." });
  return professionalId;
};
const reservationInput = z.object({
  customerName: z.string().trim().min(2).max(120),
  whatsapp: z.string().trim().min(8).max(32),
  reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTimes: z.array(z.string().regex(/^([0-1]\d|2[0-3]):(00|30)$/)).min(1).max(16),
  serviceId: z.enum(serviceIds),
  professionalId: z.enum(["amanda", "bianca"]),
  extras: z.array(z.enum(["treatment", "nailart"])).default([]),
  amountCents: z.number().int().min(0),
});
const managementInput = z.object({
  accessCode: z.string().min(1).max(256),
  customerName: z.string().trim().min(2).max(120),
  whatsapp: z.string().trim().max(32).default(""),
  reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^([0-1]\d|2[0-3]):(00|30)$/),
  serviceId: z.enum(serviceIds),
  professionalId: z.enum(["amanda", "bianca"]).default("amanda"),
});
const feedbackInput = z.object({
  customerName: z.string().trim().min(2).max(120),
  rating: z.number().int().min(1).max(5),
  message: z.string().trim().min(10).max(1000),
});
const allBookableHours = ["08:30", "09:30", "10:30", "11:30", "12:30", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30"];
const baseHoursForDate = (dateValue: string, professionalId: "amanda" | "bianca") => {
  const day = new Date(`${dateValue}T12:00:00`).getDay();
  if (day === 0) return [];
  if (day === 6) return ["08:30", "09:30", "14:00", "15:00"];
  return professionalId === "amanda" ? ["14:00"] : ["08:30", "14:00"];
};
const allowedHoursForDate = async (dateValue: string, professionalId: "amanda" | "bianca") => {
  const base = baseHoursForDate(dateValue, professionalId);
  if (!base.length) return [];
  try {
    const released = await getReleasedSlotsForDate(dateValue, professionalId);
    return Array.from(new Set([...base, ...released.map(slot => slot.startTime)]));
  } catch {
    return base;
  }
};
const serviceAllowedFor = (professionalId: "amanda" | "bianca", serviceId: string) => professionalId === "amanda" ? amandaServices.includes(serviceId as typeof amandaServices[number]) : biancaServices.includes(serviceId as typeof biancaServices[number]);

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => { const cookieOptions = getSessionCookieOptions(ctx.req); ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 }); return { success: true } as const; }),
  }),
  reservations: router({
    byDate: publicProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), professionalId: z.enum(["amanda", "bianca"]).default("amanda") })).query(({ input }) => getReservationsForDate(input.date, input.professionalId)),
    mine: publicProcedure.input(z.object({ whatsapp: z.string().trim().min(8).max(32) })).query(({ input }) => getReservationsByWhatsapp(input.whatsapp)),
    create: publicProcedure.input(reservationInput).mutation(async ({ input }) => {
      if (!serviceAllowedFor(input.professionalId, input.serviceId)) throw new Error("Esse serviço não está disponível para a profissional escolhida.");
      const minimumCents: Record<string, number> = { "moreno-iluminado": 55000, "loiro-iluminado": 58000, loiro: 62000 };
      if (input.professionalId === "amanda" && minimumCents[input.serviceId] !== undefined && input.amountCents < minimumCents[input.serviceId]) throw new Error("O valor informado está abaixo do preço inicial vigente para este serviço.");
      const allowedHours = await allowedHoursForDate(input.reservationDate, input.professionalId);
      if (input.startTimes.some(time => !allowedHours.includes(time))) throw new Error("Esse dia não possui atendimento nesse horário.");
      const blocked = await getBlockedSlotsForDate(input.reservationDate, input.professionalId);
      if (input.startTimes.some(time => blocked.some(item => item.startTime === time))) throw new Error("Um dos horários escolhidos foi bloqueado pela gestão. Atualize a agenda e escolha outro.");
      const conflicts = await findConflictingReservations(input.reservationDate, input.startTimes, input.professionalId);
      if (conflicts.length > 0) throw new Error("Esse horário já foi escolhido. Atualize a agenda e selecione outra opção.");
      const bookingCode = `RN-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const [h, m] = input.startTimes[input.startTimes.length - 1].split(":").map(Number);
      const end = h * 60 + m + 60;
      const created = await createReservation({ bookingCode, customerName: input.customerName, whatsapp: input.whatsapp, reservationDate: input.reservationDate, reservedHours: JSON.stringify(input.startTimes), startTime: input.startTimes[0], endTime: `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`, resources: JSON.stringify([input.serviceId]), professionalId: input.professionalId, extras: JSON.stringify(input.extras), amountCents: input.amountCents });
      void sendPushToAll({ title: "Novo agendamento · Renova", body: `${input.customerName} agendou ${serviceNames[input.serviceId] ?? input.serviceId} para ${input.reservationDate} às ${input.startTimes.join(", ")} com ${input.professionalId === "amanda" ? "Amanda Vieira" : "Bianca"}.`, url: "/" });
      return { bookingCode, reservation: created };
    }),
    cancel: publicProcedure.input(z.object({ bookingCode: z.string().min(4), whatsapp: z.string().trim().min(8).max(32) })).mutation(async ({ input }) => { await cancelReservation(input.bookingCode, input.whatsapp); return { success: true } as const; }),
  }),
  availability: router({
    blockedByDate: publicProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), professionalId: z.enum(["amanda", "bianca"]).default("amanda") })).query(({ input }) => getBlockedSlotsForDate(input.date, input.professionalId)),
    releasedByDate: publicProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), professionalId: z.enum(["amanda", "bianca"]).default("amanda") })).query(({ input }) => getReleasedSlotsForDate(input.date, input.professionalId)),
  }),
  push: router({
    publicKey: publicProcedure.query(() => ({ publicKey: PUSH_PUBLIC_KEY })),
    subscribe: publicProcedure.input(z.object({ endpoint: z.string().url().max(500), keys: z.object({ p256dh: z.string().min(16).max(255), auth: z.string().min(8).max(255) }) })).mutation(async ({ input }) => { await savePushSubscription({ endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth }); return { success: true } as const; }),
  }),
  feedbacks: router({
    create: publicProcedure.input(feedbackInput).mutation(({ input }) => createFeedback(input)),
    list: publicProcedure.input(z.object({ accessCode: managementCode })).query(({ input, ctx }) => { requireManagementAccess(ctx, input.accessCode); return getFeedbacks(); }),
    delete: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), id: z.number().int().positive() })).mutation(({ input, ctx }) => { requireManagementAccess(ctx, input.accessCode); return deleteFeedback(input.id); }),
  }),
  management: router({
    authenticate: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256) })).mutation(({ input, ctx }) => ({ professionalId: requireManagementAccess(ctx, input.accessCode) })),
    week: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).query(({ input, ctx }) => { const professional = requireManagementAccess(ctx, input.accessCode); return getReservationsForRange(input.startDate, input.endDate, professional === "amanda" ? undefined : "bianca"); }),
    blocked: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).query(({ input, ctx }) => { const professional = requireManagementAccess(ctx, input.accessCode); return getBlockedSlotsForRange(input.startDate, input.endDate, professional); }),
    create: publicProcedure.input(managementInput).mutation(async ({ input, ctx }) => {
      const professionalId = requireManagementAccess(ctx, input.accessCode);
      if (input.professionalId !== professionalId && professionalId === "bianca") throw new Error("Acesso restrito à agenda da Bianca.");
      if (!(await allowedHoursForDate(input.reservationDate, professionalId)).includes(input.startTime)) throw new Error("Esse dia não possui atendimento nesse horário.");
      if (!serviceAllowedFor(professionalId, input.serviceId)) throw new Error("Esse serviço não está disponível para a profissional escolhida.");
      const conflicts = await findConflictingReservations(input.reservationDate, [input.startTime], input.professionalId);
      if (conflicts.length > 0) throw new Error("Esse horário já está lotado para duas clientes.");
      const [h, m] = input.startTime.split(":").map(Number);
      const end = h * 60 + m + 60;
      const bookingCode = `RN-M-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      return createManualReservation({ bookingCode, customerName: input.customerName, whatsapp: input.whatsapp, reservationDate: input.reservationDate, reservedHours: JSON.stringify([input.startTime]), startTime: input.startTime, endTime: `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`, resources: JSON.stringify([input.serviceId]), professionalId: input.professionalId, extras: "[]", amountCents: 0 });
    }),
    delete: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), id: z.number().int().positive() })).mutation(({ input, ctx }) => { const professional = requireManagementAccess(ctx, input.accessCode); return deleteReservationById(input.id, professional === "bianca" ? "bianca" : undefined); }),
    block: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), blockDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startTime: z.string().regex(/^([0-1]\d|2[0-3]):(00|30)$/), reason: z.string().trim().max(160).optional() })).mutation(async ({ input, ctx }) => { const professionalId = requireManagementAccess(ctx, input.accessCode); if (!(await allowedHoursForDate(input.blockDate, professionalId)).includes(input.startTime)) throw new Error("Esse horário não está dentro do funcionamento do salão."); return createBlockedSlot({ blockDate: input.blockDate, startTime: input.startTime, professionalId, reason: input.reason }); }),
    unblock: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), id: z.number().int().positive() })).mutation(({ input, ctx }) => deleteBlockedSlot(input.id, requireManagementAccess(ctx, input.accessCode))),
    released: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).query(({ input, ctx }) => { const professional = requireManagementAccess(ctx, input.accessCode); return getReleasedSlotsForRange(input.startDate, input.endDate, professional === "amanda" ? undefined : "bianca"); }),
    release: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(93), startTimes: z.array(z.string().regex(/^([0-1]\d|2[0-3]):(00|30)$/)).min(1).max(16) })).mutation(async ({ input, ctx }) => { const professionalId = requireManagementAccess(ctx, input.accessCode); const results = []; for (const date of input.dates) for (const startTime of input.startTimes) { if (!allBookableHours.includes(startTime)) continue; if (baseHoursForDate(date, professionalId).includes(startTime)) continue; results.push(await createReleasedSlot({ releaseDate: date, startTime, professionalId })); } return results; }),
    unreleased: publicProcedure.input(z.object({ accessCode: z.string().min(1).max(256), id: z.number().int().positive() })).mutation(({ input, ctx }) => deleteReleasedSlot(input.id, requireManagementAccess(ctx, input.accessCode))),
  }),
});

export type AppRouter = typeof appRouter;
