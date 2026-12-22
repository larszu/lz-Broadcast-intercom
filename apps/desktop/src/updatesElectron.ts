// Connects the update sequence (updates.ts) to Electron: electron-updater
// reads the GitHub releases, the window gets the state and three buttons.
import { app, ipcMain, net, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { autoUpdater, CancellationToken } from "electron-updater";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { downloadVerified, offerFrom, RELEASES_URL, releasePage, Updates, updateWay, verifyFile, type Manifest, type Offer } from "./updates";

/** How long the installer may take to end the app before it counts as stuck. */
const INSTALL_WATCHDOG_MS = 20_000;

function codesign(): string | null {
	if (process.platform !== "darwin") return null;
	const bundle = path.resolve(app.getPath("exe"), "..", "..", "..");
	const result = spawnSync("codesign", ["-dv", "--verbose=2", bundle], { encoding: "utf8", timeout: 5000 });
	return result.error ? null : `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

/** Returns "open the update window", for the menu. */
export function setUpUpdates(window: () => BrowserWindow | null, fromWindow: (e: IpcMainInvokeEvent) => boolean): () => void {
	const way = updateWay({ platform: process.platform, portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE), codesign: codesign() });
	const send = (channel: string, ...args: unknown[]) => {
		const target = window();
		if (target && !target.isDestroyed()) target.webContents.send(channel, ...args);
	};
	const dmg = (offer: Offer) => path.join(app.getPath("downloads"), offer.file.url);

	autoUpdater.autoDownload = false;
	autoUpdater.autoInstallOnAppQuit = false;
	autoUpdater.logger = null;

	const updates = new Updates({
		current: app.getVersion(),
		way,
		async check() {
			const result = await autoUpdater.checkForUpdates();
			// Null means: not packaged, there is no update channel to ask.
			if (!result) throw new Error("only the installed app can update");
			return result.isUpdateAvailable ? offerFrom(result.updateInfo as Manifest, process.platform, way) : null;
		},
		async download(offer, onPercent, signal) {
			if (way === "installer") {
				await downloadVerified(`${RELEASES_URL}/download/v${offer.version}/${offer.file.url}`, offer.file, dmg(offer), onPercent, signal,
					// Chromium's network stack knows the system's proxy, Node's does not.
					(url, init) => net.fetch(url, init));
				return;
			}
			const token = new CancellationToken();
			signal.addEventListener("abort", () => token.cancel(), { once: true });
			const progress = (info: { percent: number }) => onPercent(info.percent);
			autoUpdater.on("download-progress", progress);
			try {
				await autoUpdater.downloadUpdate(token);
			} finally {
				autoUpdater.off("download-progress", progress);
			}
		},
		async install(offer) {
			if (way === "installer") {
				// Hours may lie between the download and this click.
				await verifyFile(dmg(offer), offer.file);
				const problem = await shell.openPath(dmg(offer));
				if (problem) throw new Error(problem);
				app.quit();
				return;
			}
			autoUpdater.quitAndInstall(false, true);
			setTimeout(() => updates.installFailed(new Error("the app is still running")), INSTALL_WATCHDOG_MS).unref();
		},
		changed: (state) => send("updates:state", state),
		log: (message) => console.error(message),
	});
	// Without a listener electron-updater's `error` event would throw.
	autoUpdater.on("error", (error) => updates.installFailed(error));

	const handle = (channel: string, run: () => unknown) => ipcMain.handle(channel, (e) => (fromWindow(e) ? run() : undefined));
	handle("updates:get", () => updates.state);
	handle("updates:check", () => updates.check());
	handle("updates:download", () => updates.download());
	handle("updates:cancel", () => updates.cancel());
	handle("updates:install", () => updates.install());
	handle("updates:page", () => shell.openExternal(releasePage(updates.state.version)));

	if (app.isPackaged) void updates.check(true);
	return () => {
		send("updates:open");
		void updates.check();
	};
}
