/** A mono 16-bit WAV file with a 440 Hz tone: what the checks announce. */
export function toneWav(ms, rate = 16000) {
	const samples = Math.round((ms / 1000) * rate);
	const file = Buffer.alloc(44 + samples * 2);
	file.write("RIFF", 0);
	file.writeUInt32LE(file.length - 8, 4);
	file.write("WAVEfmt ", 8);
	file.writeUInt32LE(16, 16);
	file.writeUInt16LE(1, 20);
	file.writeUInt16LE(1, 22);
	file.writeUInt32LE(rate, 24);
	file.writeUInt32LE(rate * 2, 28);
	file.writeUInt16LE(2, 32);
	file.writeUInt16LE(16, 34);
	file.write("data", 36);
	file.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i += 1) file.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
	return file;
}
