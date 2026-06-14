/**
 * pi-sidepanel-dash integration tests
 *
 * Loads the REAL extension entry point (index.ts) against the FakePi
 * harness, covering registration, the sidepanel:ready recovery
 * handshake, the lifecycle event wiring, and skill display.
 *
 * Run: node --test test/integration.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs/promises";
import {
	FakePi,
	captureBusy,
	captureRegistrations,
	sessionCtx,
} from "./_harness/fake-pi.ts";

register("./_harness/stub-hooks.mjs", import.meta.url);
const extension = (await import("../index.ts")).default;

const MODEL = { provider: "anthropic", id: "claude", contextWindow: 200_000 };

/** Boot the extension and return its registered component, with the
 *  framework's invalidate-on-event behavior emulated. Optional session
 *  `entries` feed the replay path on session_start. */
async function boot(
	pi: FakePi,
	ctx: Record<string, unknown> = {},
	entries: unknown[] = [],
) {
	const regs = captureRegistrations(pi);
	extension(pi as any);
	// Dash relies on the framework calling component.invalidate() when it
	// receives sidepanel:invalidate — emulate that contract here.
	pi.events.on("sidepanel:invalidate", () =>
		regs.at(-1)?.component.invalidate(),
	);
	await pi.fire("session_start", {}, sessionCtx(entries, { model: MODEL, ...ctx }));
	return { regs, comp: regs[0].component };
}

/** A persisted user message carrying the expanded /skill: block. */
function skillBlockEntry(name: string, location: string) {
	return {
		type: "message",
		message: {
			role: "user",
			content: [
				{
					type: "text",
					text: `<skill name="${name}" location="${location}">\nbody\n</skill>`,
				},
			],
		},
	};
}

describe("registration", () => {
	it("registers the dash tab on session_start", async () => {
		const pi = new FakePi();
		const { regs } = await boot(pi);
		assert.equal(regs.length, 1);
		assert.equal(regs[0].id, "dash");
		assert.equal(regs[0].label, "Dash");
	});

	it("re-registers on sidepanel:ready (load-order recovery)", async () => {
		const pi = new FakePi();
		const { regs } = await boot(pi);
		pi.events.emit("sidepanel:ready", {});
		assert.equal(regs.length, 2, "ready must trigger a fresh registration");
		assert.equal(regs[1].id, "dash");
	});
});

describe("lifecycle wiring", () => {
	it("shows the model from session_start ctx", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi);
		const lines: string[] = comp.render(60, 25);
		assert.ok(lines.some((l) => l.includes("anthropic/claude")));
	});

	it("captures the goal and system prompt on before_agent_start", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi);
		await pi.fire(
			"before_agent_start",
			{ prompt: "Fix the login bug" },
			{ model: MODEL, getSystemPrompt: () => "s".repeat(4000) },
		);
		// Sent section needs tokensTotal from agent_end
		await pi.fire(
			"agent_end",
			{},
			{ getContextUsage: () => ({ tokens: 10_000 }) },
		);
		const lines: string[] = comp.render(60, 30);
		assert.ok(lines.some((l) => l.includes("Fix the login bug")));
		assert.ok(lines.some((l) => l.includes("System:") && l.includes("1.0K")));
	});

	it("tracks the turn counter", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi);
		await pi.fire("turn_start", { turnIndex: 2 });
		const lines: string[] = comp.render(60, 25);
		assert.ok(lines.some((l) => l.includes("Turn:  3")));
	});

	it("updates token usage from agent_end", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi);
		await pi.fire(
			"agent_end",
			{},
			{ getContextUsage: () => ({ tokens: 50_000 }) },
		);
		const lines: string[] = comp.render(60, 25);
		assert.ok(lines.some((l) => l.includes("50.0K") && l.includes("200.0K")));
	});

	it("tolerates a ctx without getContextUsage (regression)", async () => {
		const pi = new FakePi();
		await boot(pi);
		// Must not throw — the call is optional-chained.
		await pi.fire("agent_end", {}, {});
		await pi.fire("turn_end", {}, {});
	});

	it("marks tools active on tool_call and inactive on tool_execution_end", async () => {
		const pi = new FakePi();
		pi.toolDefs = [
			{ name: "bash", description: "x".repeat(400), parameters: {} },
			{ name: "read", description: "y".repeat(40), parameters: {} },
		];
		const { comp } = await boot(pi);
		await pi.fire("before_agent_start", {}, { model: MODEL });
		// Sent section needs tokensTotal from agent_end
		await pi.fire(
			"agent_end",
			{},
			{ getContextUsage: () => ({ tokens: 10_000 }) },
		);

		await pi.fire("tool_call", { toolName: "bash" });
		let lines: string[] = comp.render(60, 30);
		assert.ok(lines.some((l) => l.includes("●") && l.includes("bash")));

		await pi.fire("tool_execution_end", { toolName: "bash" });
		lines = comp.render(60, 30);
		assert.ok(lines.some((l) => l.includes("○") && l.includes("bash")));
	});

	it("updates the model on model_select", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi);
		await pi.fire("model_select", {
			model: { provider: "openai", id: "gpt", contextWindow: 128_000 },
		});
		const lines: string[] = comp.render(60, 25);
		assert.ok(lines.some((l) => l.includes("openai/gpt")));
	});
});

// ── Skill display ───────────────────────────────────────────────────

describe("skill display", () => {
	const SKILL_MD = path.join(
		os.homedir(),
		".pi",
		"agent",
		"skills",
		"caveman",
		"SKILL.md",
	);

	async function writeSkillMd(content: string) {
		await fs.mkdir(path.dirname(SKILL_MD), { recursive: true });
		await fs.writeFile(SKILL_MD, content, "utf-8");
	}

	async function cleanup() {
		await fs.rm(path.dirname(SKILL_MD), { recursive: true, force: true });
	}

	it("reconstructs explicit skills from the session <skill> block on replay", async () => {
		await writeSkillMd("x".repeat(4000)); // ~1.0K tokens, read by addSkillFromDisk

		try {
			const pi = new FakePi();
			const { comp } = await boot(pi, {}, [
				skillBlockEntry("caveman", SKILL_MD),
			]);
			const lines: string[] = comp.render(60, 30);

			assert.ok(
				lines.some((l) => l.includes("/") && l.includes("caveman")),
				"should show explicit /caveman skill from the replayed block",
			);
			assert.ok(
				lines.some((l) => l.includes("1.0K")),
				"should show token count from SKILL.md",
			);
		} finally {
			await cleanup();
		}
	});

	it("marks an auto-read SKILL.md from replay as ~ (not /)", async () => {
		await writeSkillMd("x".repeat(4000));

		try {
			const pi = new FakePi();
			const { comp } = await boot(pi, {}, [
				{
					type: "message",
					message: {
						role: "assistant",
						content: [
							{
								type: "toolCall",
								name: "read",
								arguments: { path: SKILL_MD },
							},
						],
					},
				},
			]);
			const skillLine = comp
				.render(60, 30)
				.find((l: string) => l.includes("caveman"));
			assert.ok(skillLine, "should render the auto-read skill");
			assert.ok(skillLine!.includes("~"), "auto-read → ~");
			assert.ok(!skillLine!.includes("/"), "auto-read is not explicit");
		} finally {
			await cleanup();
		}
	});

	it("shows skills after live /skill:name input", async () => {
		await writeSkillMd("x".repeat(4000));

		try {
			const pi = new FakePi();
			const { comp } = await boot(pi);

			// Not visible before input.
			let lines: string[] = comp.render(60, 30);
			assert.ok(
				!lines.some((l) => l.includes("/") && l.includes("caveman")),
				"caveman should not be visible before input",
			);

			await pi.fire("input", { text: "/skill:caveman" }, {});
			lines = comp.render(60, 30);
			assert.ok(
				lines.some((l) => l.includes("/") && l.includes("caveman")),
				"should show explicit /caveman skill after live input",
			);
		} finally {
			await cleanup();
		}
	});
});

describe("busy + replay lifecycle", () => {
	it("flags busy with a message during replay, then clears", async () => {
		const pi = new FakePi();
		const busy = captureBusy(pi);
		await boot(pi);

		assert.equal(busy.length, 2, "busy true then false");
		assert.equal(busy[0].busy, true);
		assert.equal(busy[0].tabId, "dash");
		assert.equal(busy[0].message, "replaying session…");
		assert.equal(busy[1].busy, false);
		assert.equal(busy[1].tabId, "dash");
	});

	it("clears busy even when replay throws", async () => {
		const pi = new FakePi();
		const busy = captureBusy(pi);
		// getEntries throwing exercises the catch; the finally must still clear.
		await boot(pi, {
			sessionManager: {
				getEntries: () => {
					throw new Error("boom");
				},
			},
		});
		assert.equal(busy.at(-1)?.busy, false, "busy cleared in finally");
	});

	it("reconstructs replied token totals from assistant usage on replay", async () => {
		const pi = new FakePi();
		const { comp } = await boot(pi, {}, [
			{
				type: "message",
				message: {
					role: "assistant",
					usage: { output: 5000 },
					content: [{ type: "thinking", thinking: "z".repeat(8000) }],
				},
			},
		]);
		const lines: string[] = comp.render(60, 30);
		// output 5000 tokens, thinking est(8000)=2000 → Replied section present.
		assert.ok(lines.some((l) => l.includes("Replied")), "Replied section shows");
		assert.ok(lines.some((l) => l.includes("output")), "output row shows");
		assert.ok(lines.some((l) => l.includes("thinking")), "thinking row shows");
	});
});
