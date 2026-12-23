export function updateCheckFixture(options: {
  platform: string;
  version: string;
  signing: string | null;
  artifacts: string[];
}): { file: string; way: 'restart' | 'installer'; artifact: string };
