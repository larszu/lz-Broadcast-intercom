import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain script without types
import { verdict } from "../../../scripts/license-check.mjs";

test("licence guard: permissive passes, copyleft and silence do not", () => {
	for (const ok of ["MIT", "ISC", "Apache-2.0", "(MIT OR Apache-2.0)", "MIT/Apache-2.0", "Apache-2.0 WITH LLVM-exception", "MPL-2.0", "(LGPL-2.1 OR MIT)", "BSD-3-Clause AND MIT"]) {
		assert.equal(verdict(ok), "ok", ok);
	}
	for (const bad of ["GPL-3.0", "AGPL-3.0-only", "SSPL-1.0", "LGPL-2.1", "MIT AND GPL-2.0", "GPL-2.0-or-later WITH Classpath-exception-2.0"]) {
		assert.equal(verdict(bad), "forbidden", bad);
	}
	for (const unclear of [undefined, "", "SEE LICENSE IN LICENSE.txt", "UNLICENSED", "Custom"]) {
		assert.equal(verdict(unclear), "unclear", String(unclear));
	}
});
