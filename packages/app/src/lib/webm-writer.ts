/**
 * A WebM file (one video track) from encoded frames, written in memory: what WebCodecs' VideoEncoder hands back, plus,
 * for a see-through video, each frame's alpha encoded as a second VP8/VP9 picture (its luma is the alpha) and carried
 * in the block's BlockAdditional (BlockAddID 1), the way Chrome's MediaRecorder writes alpha and every browser and
 * ffmpeg reads it. WebCodecs can't encode alpha itself, so the caller runs two encoders and pairs their frames.
 *
 * Layout: EBML header, Segment { SeekHead, Info, Tracks, Cluster per keyframe…, Cues }, every size known.
 */

export interface WebmFrame {
  /** microseconds */
  timestamp: number;
  key: boolean;
  data: Uint8Array;
  /** the alpha picture for this frame (see-through videos) */
  alpha?: Uint8Array;
}

const enc = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** An EBML size as a variable-length integer (the shortest that holds it). */
export function vint(n: number): Uint8Array {
  for (let len = 1; len <= 8; len++) {
    // all ones is reserved (unknown size) in every length
    if (n < 2 ** (7 * len) - 1) {
      const out = new Uint8Array(len);
      let v = n;
      for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
      out[0]! |= 1 << (8 - len);
      return out;
    }
  }
  throw new Error("EBML size too large");
}

/** An unsigned integer, big-endian, in `len` bytes (default: as few as hold it). */
export function uint(n: number, len?: number): Uint8Array {
  let l = len ?? 1;
  if (len === undefined) while (n >= 2 ** (8 * l)) l++;
  const out = new Uint8Array(l);
  let v = n;
  for (let i = l - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
  return out;
}

function float64(n: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, n);
  return out;
}

const idBytes = (id: number) => uint(id);

/** One element: its id, its size, its body. */
export function el(id: number, body: Uint8Array | Uint8Array[]): Uint8Array {
  const b = Array.isArray(body) ? concat(body) : body;
  return concat([idBytes(id), vint(b.length), b]);
}

const ID = {
  EBML: 0x1a45dfa3, EBMLVersion: 0x4286, EBMLReadVersion: 0x42f7, EBMLMaxIDLength: 0x42f2, EBMLMaxSizeLength: 0x42f3,
  DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
  Segment: 0x18538067, SeekHead: 0x114d9b74, Seek: 0x4dbb, SeekID: 0x53ab, SeekPosition: 0x53ac,
  Info: 0x1549a966, TimecodeScale: 0x2ad7b1, MuxingApp: 0x4d80, WritingApp: 0x5741, Duration: 0x4489,
  Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackUID: 0x73c5, TrackType: 0x83, FlagLacing: 0x9c, CodecID: 0x86,
  DefaultDuration: 0x23e383, MaxBlockAdditionID: 0x55ee, Video: 0xe0, PixelWidth: 0xb0, PixelHeight: 0xba, AlphaMode: 0x53c0,
  Cluster: 0x1f43b675, Timecode: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, ReferenceBlock: 0xfb,
  BlockAdditions: 0x75a1, BlockMore: 0xa6, BlockAddID: 0xee, BlockAdditional: 0xa5,
  Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueTrack: 0xf7, CueClusterPosition: 0xf1,
} as const;

/** A signed 16-bit integer (block times, ReferenceBlock). */
function int16(n: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setInt16(0, n);
  return out;
}

export function writeWebm(opts: { codec: "V_VP9" | "V_VP8"; width: number; height: number; fps: number; alpha?: boolean; frames: WebmFrame[] }): Uint8Array {
  const { codec, width, height, fps, alpha = false } = opts;
  const frames = opts.frames.slice().sort((a, b) => a.timestamp - b.timestamp);
  if (!frames.length) throw new Error("no frames");
  const t0 = frames[0]!.timestamp;
  const ms = (us: number) => Math.round((us - t0) / 1000);
  const frameMs = 1000 / fps;
  const durationMs = ms(frames[frames.length - 1]!.timestamp) + frameMs;

  const header = el(ID.EBML, [
    el(ID.EBMLVersion, uint(1)), el(ID.EBMLReadVersion, uint(1)), el(ID.EBMLMaxIDLength, uint(4)), el(ID.EBMLMaxSizeLength, uint(8)),
    el(ID.DocType, enc.encode("webm")), el(ID.DocTypeVersion, uint(4)), el(ID.DocTypeReadVersion, uint(2)),
  ]);
  const info = el(ID.Info, [
    el(ID.TimecodeScale, uint(1_000_000)), el(ID.MuxingApp, enc.encode("Yumina")), el(ID.WritingApp, enc.encode("Yumina")),
    el(ID.Duration, float64(durationMs)),
  ]);
  const tracks = el(ID.Tracks, el(ID.TrackEntry, [
    el(ID.TrackNumber, uint(1)), el(ID.TrackUID, uint(1)), el(ID.TrackType, uint(1)), el(ID.FlagLacing, uint(0)),
    el(ID.CodecID, enc.encode(codec)), el(ID.DefaultDuration, uint(Math.round(1e9 / fps))),
    ...(alpha ? [el(ID.MaxBlockAdditionID, uint(1))] : []),
    el(ID.Video, [el(ID.PixelWidth, uint(width)), el(ID.PixelHeight, uint(height)), ...(alpha ? [el(ID.AlphaMode, uint(1))] : [])]),
  ]));

  // a cluster from each keyframe (the first frame is always one); block times are relative to the cluster (int16 ms)
  const clusters: { time: number; bytes: Uint8Array }[] = [];
  let cur: { time: number; blocks: Uint8Array[] } | null = null;
  let prevMs = 0;
  const flush = () => { if (cur) clusters.push({ time: cur.time, bytes: el(ID.Cluster, [el(ID.Timecode, uint(cur.time)), ...cur.blocks]) }); };
  frames.forEach((f, i) => {
    const t = ms(f.timestamp);
    const key = i === 0 || f.key;
    if (!cur || key || t - cur.time > 30_000) { flush(); cur = { time: t, blocks: [] }; }
    const rel = int16(t - cur.time);
    if (f.alpha) {
      const block = el(ID.Block, [new Uint8Array([0x81]), rel, new Uint8Array([0]), f.data]);
      const more = el(ID.BlockAdditions, el(ID.BlockMore, [el(ID.BlockAddID, uint(1)), el(ID.BlockAdditional, f.alpha)]));
      // a block group without a ReferenceBlock is a keyframe
      cur.blocks.push(el(ID.BlockGroup, key ? [block, more] : [block, el(ID.ReferenceBlock, int16(prevMs - t)), more]));
    } else {
      cur.blocks.push(el(ID.SimpleBlock, [new Uint8Array([0x81]), rel, new Uint8Array([key ? 0x80 : 0]), f.data]));
    }
    prevMs = t;
  });
  flush();

  // positions are from the start of the segment's body; the seek head comes first, so it is built at a fixed size
  const seekEntry = (id: number, pos: number) => el(ID.Seek, [el(ID.SeekID, idBytes(id)), el(ID.SeekPosition, uint(pos, 8))]);
  const seekHeadFor = (infoPos: number, tracksPos: number, cuesPos: number) =>
    el(ID.SeekHead, [seekEntry(ID.Info, infoPos), seekEntry(ID.Tracks, tracksPos), seekEntry(ID.Cues, cuesPos)]);
  const S = seekHeadFor(0, 0, 0).length;
  const infoPos = S, tracksPos = infoPos + info.length;
  let pos = tracksPos + tracks.length;
  const cuePoints: Uint8Array[] = [];
  for (const c of clusters) {
    cuePoints.push(el(ID.CuePoint, [el(ID.CueTime, uint(c.time)), el(ID.CueTrackPositions, [el(ID.CueTrack, uint(1)), el(ID.CueClusterPosition, uint(pos, 8))])]));
    pos += c.bytes.length;
  }
  const cues = el(ID.Cues, cuePoints);
  const seekHead = seekHeadFor(infoPos, tracksPos, pos);
  const segment = el(ID.Segment, [seekHead, info, tracks, ...clusters.map((c) => c.bytes), cues]);
  return concat([header, segment]);
}
