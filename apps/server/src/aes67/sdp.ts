// The description of an AES67 stream (SDP, RFC 4566), as far as receiving it
// needs it: address, port, encoding, channels. Dante devices in AES67 mode
// announce exactly this over SAP; other devices offer it for copying.
import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import type { Aes67Stream } from "@broadcast/shared";

/** Larger than any real one; a description comes from the network. */
export const SDP_MAX_BYTES = 8192;

export const isMulticast = (address: string) => {
	const first = Number(address.split(".")[0]);
	return first >= 224 && first <= 239;
};

const plain = (text: string) => text.replace(/\p{Cc}/gu, " ").trim().slice(0, 100);

/** The first audio stream in it, or what is wrong with the text. */
export function parseSdp(text: string): Aes67Stream | string {
	if (Buffer.byteLength(text) > SDP_MAX_BYTES) return "The SDP is too long";
	const lines = text.split(/\r?\n/).map((line) => line.trim());
	if (lines[0] !== "v=0") return "This is no SDP: it has to start with v=0";

	const session: string[] = [];
	const media: string[][] = [];
	for (const line of lines) {
		if (line.startsWith("m=")) media.push([]);
		(media.at(-1) ?? session).push(line);
	}
	const audio = media.find((block) => block[0].startsWith("m=audio "));
	if (!audio) return "The SDP describes no audio";
	/** A line of the stream counts before one of the whole session. */
	const value = (prefix: string) => [...audio, ...session].find((line) => line.startsWith(prefix))?.slice(prefix.length);

	const [, portText, profile, ptText] = audio[0].split(" ");
	const port = Number(portText?.split("/")[0]);
	const payloadType = Number(ptText);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return "The SDP names no usable port";
	if (profile !== "RTP/AVP") return `Only RTP/AVP is supported, not ${plain(profile ?? "nothing")}`;
	if (!Number.isInteger(payloadType) || payloadType < 0 || payloadType > 127) return "The SDP names no payload type";

	const address = value("c=IN IP4 ")?.split("/")[0] ?? "";
	if (!isIPv4(address)) return "The SDP names no IPv4 address";

	const format = audio.map((line) => /^a=rtpmap:(\d+) ([\w-]+)\/(\d+)(?:\/(\d+))?$/i.exec(line)).find((hit) => Number(hit?.[1]) === payloadType);
	if (!format) return "The SDP does not say how the sound is encoded";
	const encoding = format[2].toUpperCase();
	const sampleRate = Number(format[3]);
	const channels = Number(format[4] ?? 1);
	if (encoding !== "L24" && encoding !== "L16") return `Only L24 and L16 are supported, not ${plain(encoding)}`;
	if (sampleRate !== 48000) return `Only 48 kHz is supported, not ${sampleRate / 1000} kHz`;
	if (channels < 1 || channels > 64) return `The stream has ${channels} channels; 1 to 64 are possible`;

	// With `a=source-filter: incl IN IP4 <group> <source>` only that sender counts.
	const filter = value("a=source-filter:")?.trim().split(/\s+/) ?? [];
	const source = filter[0] === "incl" && isIPv4(filter[4] ?? "") ? filter[4] : undefined;

	// The origin without its version stays the same when a device changes the stream.
	const origin = value("o=")?.split(" ") ?? [];
	const identity = origin.length >= 6 ? [origin[0], origin[1], origin[3], origin[4], origin[5]].join(" ") : `${address}:${port}`;
	return {
		id: createHash("sha256").update(identity).digest("hex").slice(0, 16),
		name: plain(value("s=") ?? "") || `${address}:${port}`,
		address,
		port,
		payloadType,
		encoding,
		channels,
		...(source ? { source } : {}),
	};
}


