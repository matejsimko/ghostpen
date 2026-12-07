/** Public-domain paintings (The Met Open Access, CC0) and CC0 statues (Poly Haven). See CREDITS.md. */

const base = import.meta.env.BASE_URL + 'assets/';

export interface Painting {
  url: string;
  title: string;
  artist: string;
  date: string;
  /** where "Ponor do obrazu" dives in, as 0–1 image coordinates */
  focus: [number, number];
  /** fraction of each edge to crop (scans include a bit of black border) */
  inset: number;
}

export const PAINTINGS: Painting[] = (
  [
    { url: 'great-wave.jpg', title: 'The Great Wave', artist: 'Katsushika Hokusai', date: 'ca. 1830–32', focus: [0.64, 0.67], inset: 0.01 },
    { url: 'wheat-field-cypresses.jpg', title: 'Wheat Field with Cypresses', artist: 'Vincent van Gogh', date: '1889', focus: [0.82, 0.45], inset: 0.03 },
    { url: 'self-portrait-straw-hat.jpg', title: 'Self-Portrait with a Straw Hat', artist: 'Vincent van Gogh', date: '1887', focus: [0.53, 0.4], inset: 0.01 },
    { url: 'harvesters.jpg', title: 'The Harvesters', artist: 'Pieter Bruegel the Elder', date: '1565', focus: [0.72, 0.31], inset: 0.01 },
    { url: 'irises.jpg', title: 'Irises', artist: 'Vincent van Gogh', date: '1890', focus: [0.5, 0.36], inset: 0.01 },
    { url: 'circus-sideshow.jpg', title: 'Circus Sideshow', artist: 'Georges Seurat', date: '1887–88', focus: [0.5, 0.3], inset: 0.015 },
    { url: 'water-pitcher.jpg', title: 'Young Woman with a Water Pitcher', artist: 'Johannes Vermeer', date: 'ca. 1662', focus: [0.8, 0.2], inset: 0.02 },
  ] satisfies Painting[]
).map((p) => ({ ...p, url: base + 'art/' + p.url }));

export const credit = (p: Painting) => `${p.title} · ${p.artist}, ${p.date}`;

export const MODELS = ['marble_bust_01', 'horse_statue_01', 'bronze_whale_statue'].map((id) => base + `models/${id}/${id}.gltf`);

/** positive modulo */
export const mod = (n: number, m: number) => ((n % m) + m) % m;

const images = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = images.get(url);
  if (!p) {
    const img = new Image();
    img.src = url;
    p = img.decode().then(() => img);
    images.set(url, p);
  }
  return p;
}
