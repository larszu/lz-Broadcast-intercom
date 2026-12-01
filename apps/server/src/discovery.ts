// The core announces itself on the local network (mDNS / DNS-SD), so that
// apps, panels and bridges find it without anyone typing an address.
//
//   _lzintercom._tcp   port = the plain HTTP port
//   TXT  tls=<https port>  media=<WebRTC port>  fp=<SHA-256 of the certificate>
//        proto=talktome-1.6.9  v=1
//
// The fingerprint in the TXT record is a convenience, not a proof: whoever can
// answer mDNS can lie in it. A client shows it and pins what the user confirms.
import { hostname } from "node:os";
import { Bonjour } from "bonjour-service";

export const SERVICE_TYPE = "lzintercom";

export interface CoreAnnouncement {
	port: number;
	tlsPort: number | null;
	mediaPort: number | null;
	fingerprint: string | null;
	name?: string;
}

export function announcementTxt(a: CoreAnnouncement): Record<string, string> {
	return {
		v: "1",
		proto: "talktome-1.6.9",
		...(a.tlsPort ? { tls: String(a.tlsPort) } : {}),
		...(a.mediaPort ? { media: String(a.mediaPort) } : {}),
		// Without the colons: a TXT entry is limited to 255 bytes, and this keeps it short.
		...(a.fingerprint ? { fp: a.fingerprint.replaceAll(":", "") } : {}),
	};
}

/** Publishes the service. Returns the function that withdraws it. Never throws. */
export function announceCore(a: CoreAnnouncement): () => void {
	try {
		const bonjour = new Bonjour(undefined, (error: unknown) => {
			console.error("mDNS:", error instanceof Error ? error.message : error);
		});
		const service = bonjour.publish({
			name: a.name || `LZ Intercom (${hostname().replace(/\.local$/, "")})`,
			type: SERVICE_TYPE,
			port: a.port,
			txt: announcementTxt(a),
		});
		service.on("error", (error: unknown) => console.error("mDNS:", error instanceof Error ? error.message : error));
		return () => {
			try {
				bonjour.unpublishAll(() => bonjour.destroy());
			} catch {
				// Shutting down anyway.
			}
		};
	} catch (error) {
		console.error("mDNS announcement failed:", error instanceof Error ? error.message : error);
		return () => {};
	}
}
