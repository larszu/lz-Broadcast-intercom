import { test } from "node:test";
import assert from "node:assert/strict";
// The packaged updater's independent fixture selection also runs on Linux.
import { updateCheckFixture } from "../update-check-fixture.mjs";

const signed = "Authority=Developer ID Application: Example (ABCDE12345)\nTeamIdentifier=ABCDE12345\n";
const common = { platform: "darwin", version: "99.0.0", signing: signed, artifacts: ["LZ-Broadcast-Intercom-0.5.0-universal.zip", "LZ-Broadcast-Intercom-0.5.0-universal.dmg", "LZ-Broadcast-Intercom-0.5.0-x64.exe", "LZ-Broadcast-Intercom-0.5.0-portable.exe"] };

test("signed Mac fixture must use the actual universal zip and restart path", () => {
	assert.deepEqual(updateCheckFixture(common), { file: "LZ-Broadcast-Intercom-99.0.0-universal.zip", way: "restart", artifact: common.artifacts[0] });
	assert.throws(() => updateCheckFixture({ ...common, artifacts: [common.artifacts[1]] }), /Exactly one/);
	assert.throws(() => updateCheckFixture({ ...common, artifacts: [...common.artifacts, "LZ-Broadcast-Intercom-0.4.0-universal.zip"] }), /Exactly one/);
});
test("unsigned fallback paths are still tested without launching installers", () => {
	assert.deepEqual(updateCheckFixture({ ...common, signing: "Signature=adhoc\nTeamIdentifier=not set\n" }), { file: "LZ-Broadcast-Intercom-99.0.0-universal.dmg", way: "installer", artifact: common.artifacts[1] });
	assert.deepEqual(updateCheckFixture({ ...common, platform: "win32", signing: null }), { file: "LZ-Broadcast-Intercom-99.0.0-x64.exe", way: "restart", artifact: common.artifacts[2] });
});
