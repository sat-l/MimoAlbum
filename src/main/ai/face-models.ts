import type { InferenceSession as Session } from 'onnxruntime-node'
import { DETECT_SIZE, FACE_SIZE, decodeFaces, type DetectorOutputs, type Face } from '@shared/faces'
import { normalize } from './clip'

export interface FaceSessions {
  /** YuNet: finds faces and their 5 points. */
  detector: Session
  /** SFace: one 128-number embedding per aligned face. */
  recognizer: Session
}

/** Runs the face models. Inputs come prepared by face-prep.ts in the main process. */
export class FaceModels {
  constructor(
    private readonly sessions: FaceSessions,
    private readonly ort: typeof import('onnxruntime-node')
  ) {}

  /** Faces in a detector input (see shared/faces detectorInput), in its pixels, best first. */
  async detect(input: Float32Array): Promise<Face[]> {
    const out = await this.sessions.detector.run({ input: new this.ort.Tensor('float32', input, [1, 3, DETECT_SIZE, DETECT_SIZE]) })
    const flat: DetectorOutputs = {}
    for (const [name, t] of Object.entries(out)) flat[name] = t.data as Float32Array
    return decodeFaces(flat)
  }

  /** One embedding (length 1) per aligned face. The model takes one face at a time. */
  async embed(faces: Float32Array[]): Promise<Float32Array[]> {
    const out: Float32Array[] = []
    for (const f of faces) {
      const r = await this.sessions.recognizer.run({ data: new this.ort.Tensor('float32', f, [1, 3, FACE_SIZE, FACE_SIZE]) })
      out.push(normalize(r.fc1.data as Float32Array))
    }
    return out
  }
}
