import { describe, expect, it } from "vitest";
import { argChoiceSource, choiceSource } from "./paramChoices";

describe("paramChoices", () => {
  it("lists a repository's branches only once the repository is picked", () => {
    expect(choiceSource("branches", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect(choiceSource("dbSchemas", {}, "ws", "es")?.blocked).toBe("flows.choices.needsConnection");
    expect(choiceSource("timezones", {}, "ws", "es")?.blocked).toBeNull();
  });

  it("lists a cluster's objects by the kind the node works on", () => {
    const objects = choiceSource("kubeObjects", { kubeContext: "dev", namespace: "shop", k8sKind: "deployments", k8sOp: "k8sGet" }, "ws", "es");
    expect(objects?.blocked).toBeNull();
    expect(objects?.key).toContain("deployments");
    // A pod's logs take a pod whatever the kind says.
    expect(choiceSource("kubeObjects", { k8sKind: "deployments", k8sOp: "k8sLogs" }, "ws", "es")?.key).toContain("pods");
    expect(choiceSource("kubeContainers", { k8sName: "api-1" }, "ws", "es")?.key).toContain("api-1");
    expect(choiceSource("kubeLabels", {}, "ws", "es")).not.toBeNull();
  });

  it("lists an app's own things for the app nodes", async () => {
    expect(choiceSource("vaultFields", {}, "ws", "es")?.blocked).toBe("flows.choices.needsVaultItem");
    expect(choiceSource("vaultFields", { item: "v1" }, "ws", "es")?.blocked).toBeNull();
    const views = await choiceSource("appViews", { openKind: "view" }, "ws", "es")!.load();
    expect(views.some((view) => view.value === "notes")).toBe(true);
    expect(choiceSource("appViews", { openKind: "url" }, "ws", "es")).toBeNull();
    for (const source of ["noteBooks", "diagrams", "docPages"]) expect(choiceSource(source, {}, "ws", "es")).not.toBeNull();
  });

  it("lists a workbook's sheets once it is picked, and the flows' variables", () => {
    expect(choiceSource("sheets", {}, "ws", "es")?.blocked).toBe("flows.choices.needsSpreadsheet");
    expect(choiceSource("sheets", { path: "={{ $json.path }}" }, "ws", "es")?.blocked).toBe("flows.choices.needsSpreadsheet");
    expect(choiceSource("sheets", { path: "~/pedidos.xlsx" }, "ws", "es")?.key).toContain("pedidos.xlsx");
    expect(choiceSource("flowVariables", {}, "ws", "es")?.blocked).toBeNull();
  });

  it("answers null for a source it does not know", () => {
    expect(choiceSource("nope", {}, "ws", "es")).toBeNull();
  });

  it("reads an app command's argument by its name", () => {
    expect(argChoiceSource("projectId", {}, "ws", "es")).not.toBeNull();
    expect(argChoiceSource("connection_id", {}, "ws", "es")).not.toBeNull();
    expect(argChoiceSource("targetBranch", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect(argChoiceSource("message", {}, "ws", "es")).toBeNull();
  });

  it("offers the static lists right away", async () => {
    const zones = await choiceSource("timezones", {}, "ws", "es")!.load();
    expect(zones.some((zone) => zone.value === "America/Santiago")).toBe(true);
    const countries = await choiceSource("holidayCountries", {}, "ws", "es")!.load();
    expect(countries.find((c) => c.value === "CL")?.label).toContain("CL");
  });

  it("offers the AI nodes' models and voices by the engine they name", async () => {
    const values = async (source: string, params: Record<string, unknown>) =>
      (await choiceSource(source, params, "ws", "es")!.load()).map((c) => c.value);
    expect(await values("speechVoices", { speechEngine: "openaiApi" })).toContain("alloy");
    expect(await values("speechVoices", { speechEngine: "elevenlabs" })).toEqual([]);
    expect(await values("whisperModels", { transcribeEngine: "codeflowWhisper" })).toEqual(["tiny", "base", "small", "turbo"]);
    expect(await values("transcribeModels", { transcribeEngine: "gemini" })).toContain("gemini-2.5-flash");
    expect(await values("imageModels", {})).toContain("gpt-image-1");
    expect(choiceSource("speechVoices", { speechEngine: "openaiApi" }, "ws", "es")!.key).not.toBe(
      choiceSource("speechVoices", { speechEngine: "systemVoice" }, "ws", "es")!.key,
    );
    expect(await values("audioLanguages", {})).toContain("es");
  });

  it("lists a pull request's threads and findings only once the pull request is named", async () => {
    expect(choiceSource("pullRequests", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect(choiceSource("pullRequests", { project: "p1" }, "ws", "es")?.blocked).toBeNull();
    expect(choiceSource("prThreads", { project: "p1" }, "ws", "es")?.blocked).toBe("flows.choices.needsPr");
    expect(choiceSource("prThreads", { project: "p1", prId: "={{ $json.prId }}" }, "ws", "es")?.blocked).toBe("flows.choices.needsPr");
    expect(choiceSource("prFindings", { project: "p1", prId: "#12" }, "ws", "es")?.blocked).toBeNull();
    // «Resolver con IA» picks among threads or findings by what it fixes.
    expect(choiceSource("prFixTargets", { project: "p1", prId: 12, fixSource: "fixThreads" }, "ws", "es")?.key).toContain("threads");
    expect(choiceSource("prFixTargets", { project: "p1", prId: 12 }, "ws", "es")?.key).toContain("findings");
    expect(choiceSource("commits", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect((await choiceSource("preids", {}, "ws", "es")!.load()).map((c) => c.value)).toContain("rc");
  });

  it("offers the triggers' mail criteria and folders, and a pod's containers for its log", async () => {
    const criteria = await choiceSource("imapCriteria", {}, "ws", "es")!.load();
    expect(criteria.find((c) => c.value === "UNSEEN")?.label).toContain("sin leer");
    const folders = await choiceSource("outlookFolders", {}, "ws", "en")!.load();
    expect(folders.map((c) => c.value)).toContain("sentitems");
    expect(choiceSource("serviceNames", {}, "ws", "es")).not.toBeNull();
    expect(choiceSource("containers", { logSource: "logPod", k8sName: "api-1" }, "ws", "es")?.key).toContain("api-1");
  });
});

describe("paramChoices · network and messaging nodes", () => {
  it("asks for what a list needs before reading it", () => {
    expect(choiceSource("remoteEntries", {}, "ws", "es")?.blocked).toBe("flows.choices.needsHost");
    expect(choiceSource("remoteEntries", { host: "h1", remotePath: "/srv" }, "ws", "es")?.key).toContain("/srv");
    expect(choiceSource("grpcServices", {}, "ws", "es")?.blocked).toBe("flows.choices.needsEndpoint");
    expect(choiceSource("grpcMethods", { source: "proto" }, "ws", "es")?.blocked).toBe("flows.choices.needsProto");
    expect(choiceSource("grpcMethods", { endpoint: "localhost:50051", service: "pedidos.v1.Pedidos" }, "ws", "es")?.key).toContain("pedidos.v1.Pedidos");
    // Brokers written in another order are the same connection's.
    expect(choiceSource("messagingTopics", { brokers: "b:9092, a:9092" }, "ws", "es")?.key).toContain("a:9092,b:9092");
    for (const source of ["apiUrls", "apiGrpcUrls", "messagingQueues", "messagingBrokers"]) {
      expect(choiceSource(source, {}, "ws", "es")?.blocked).toBeNull();
    }
  });

  it("offers the fixed sets right away", async () => {
    const regions = await choiceSource("awsRegions", {}, "ws", "es")!.load();
    expect(regions.map((c) => c.value)).toContain("sa-east-1");
    const services = await choiceSource("awsServices", {}, "ws", "es")!.load();
    expect(services.find((c) => c.value === "lambda")?.label).toContain("Lambda");
    const languages = await choiceSource("searchLanguages", {}, "ws", "es")!.load();
    expect(languages.find((c) => c.value === "es")?.label).toContain("es");
    const types = await choiceSource("mimeTypes", {}, "ws", "es")!.load();
    expect(types.map((c) => c.value)).toContain("application/json");
  });
});
