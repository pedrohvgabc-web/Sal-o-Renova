import { describe, expect, it } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

function context(role: "admin" | "user" = "user", configured = true): TrpcContext {
  return {
    managementMasterCode: configured ? "TEST_ONLY_MASTER_CODE_7f3c9a" : undefined,
    managementBiancaCode: configured ? "TEST_ONLY_BIANCA_CODE_2d8e6b" : undefined,
    user: { id: 1, openId: "management-test", email: "test@example.com", name: "Teste", loginMethod: "test", role, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("painel Renova Gestão", () => {
  it("protege a agenda semanal para administradores", async () => {
    const caller = appRouter.createCaller(context("user"));
    await expect(caller.management.week({ accessCode: "0000" as "TEST_ONLY_MASTER_CODE_7f3c9a", startDate: "2026-09-14", endDate: "2026-09-20" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("não permite cadastrar atendimento fora do horário do salão", async () => {
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.management.create({ accessCode: "TEST_ONLY_MASTER_CODE_7f3c9a", customerName: "Cliente Teste", whatsapp: "69999999999", reservationDate: "2026-09-20", startTime: "14:00", serviceId: "loiros" })).rejects.toThrow("não possui atendimento");
  });

  it("não permite cadastro manual fora do catálogo de horários", async () => {
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.management.create({ accessCode: "TEST_ONLY_MASTER_CODE_7f3c9a", customerName: "Cliente Teste", whatsapp: "69999999999", reservationDate: "2026-09-15", startTime: "10:00", serviceId: "cronograma" })).rejects.toThrow("não possui atendimento");
  });

  it("não permite bloquear domingo ou horários fechados", async () => {
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.management.block({ accessCode: "TEST_ONLY_MASTER_CODE_7f3c9a", blockDate: "2026-09-20", startTime: "14:00", reason: "Compromisso" })).rejects.toThrow("não está dentro do funcionamento");
  });

  it("permite que a senha da Bianca valide bloqueios próprios", async () => {
    const caller = appRouter.createCaller(context("user"));
    await expect(caller.management.block({ accessCode: "TEST_ONLY_BIANCA_CODE_2d8e6b", blockDate: "2026-09-20", startTime: "14:00", reason: "Compromisso" })).rejects.toThrow("não está dentro do funcionamento");
  });

  it("não permite que Bianca lance atendimento na agenda da Amanda", async () => {
    const caller = appRouter.createCaller(context("user"));
    await expect(caller.management.create({ accessCode: "TEST_ONLY_BIANCA_CODE_2d8e6b", customerName: "Cliente Teste", whatsapp: "69999999999", reservationDate: "2026-09-15", startTime: "14:00", serviceId: "loiros", professionalId: "amanda" })).rejects.toThrow("Acesso restrito à agenda da Bianca");
  });
});


describe("autenticação da gestão no servidor", () => {
  it("identifica perfis somente após validação no backend", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.management.authenticate({ accessCode: "TEST_ONLY_MASTER_CODE_7f3c9a" })).resolves.toEqual({ professionalId: "amanda" });
    await expect(caller.management.authenticate({ accessCode: "TEST_ONLY_BIANCA_CODE_2d8e6b" })).resolves.toEqual({ professionalId: "bianca" });
  });
  it("rejeita código inválido ou ausente da configuração", async () => {
    await expect(appRouter.createCaller(context()).management.authenticate({ accessCode: "TEST_ONLY_INVALID_CODE" })).rejects.toThrow("Código de acesso inválido ou não configurado.");
    await expect(appRouter.createCaller(context("admin", false)).management.authenticate({ accessCode: "TEST_ONLY_MASTER_CODE_7f3c9a" })).rejects.toThrow("Código de acesso inválido ou não configurado.");
  });
  it("recusa valor abaixo do mínimo vigente sem gravar reserva", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.reservations.create({ customerName: "Cliente Teste", whatsapp: "69999999999", reservationDate: "2026-12-08", startTimes: ["14:00"], serviceId: "loiro", professionalId: "amanda", extras: [], amountCents: 61999 })).rejects.toThrow("abaixo do preço inicial vigente");
  });
});
