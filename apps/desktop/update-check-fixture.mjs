// Select the packaged-update test file independently from the application.
// All paths serve the real artifact produced by electron-builder; a signed Mac
// must use the ZIP because Squirrel.Mac verifies the code signature inside it.
export function updateCheckFixture({ platform, version, signing, artifacts }) {
	const mac = platform === "darwin";
	const signed = mac && /^Authority=Developer ID Application:/m.test(signing ?? "") && /^TeamIdentifier=[A-Z0-9]{10}\s*$/m.test(signing ?? "") && !/^Signature=adhoc\s*$/m.test(signing ?? "");
	const way = mac && !signed ? "installer" : "restart";
	const suffix = mac ? (signed ? "universal.zip" : "universal.dmg") : "x64.exe";
	const packages = artifacts.filter((name) => /^LZ-Broadcast-Intercom-[0-9][0-9A-Za-z.-]*-/.test(name) && name.endsWith(`-${suffix}`));
	if (packages.length !== 1) throw new Error(`Exactly one ${suffix} artifact from electron-builder is required`);
	return { file: `LZ-Broadcast-Intercom-${version}-${suffix}`, way, artifact: packages[0] };
}
