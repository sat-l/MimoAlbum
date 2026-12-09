import type { InferenceSession as Session } from 'onnxruntime-node'
import { REC_HEIGHT, ctcDecode, findTextBoxes, type ReadLine, type TextBox } from '@shared/ocr'
// The recognizer's characters, from the model's own inference.yml (PP-OCRv5 latin, Apache 2.0).
import CHARS from './ocr-latin-chars.json'

export interface TextSessions {
  /** PP-OCRv5 mobile detector: where text is. */
  detector: Session
  /** PP-OCRv5 latin recognizer: reads one line. */
  recognizer: Session
}

/** Runs the text models. Inputs come prepared by the main process (see AiEngine.readText). */
export class TextModels {
  constructor(
    private readonly sessions: TextSessions,
    private readonly ort: typeof import('onnxruntime-node')
  ) {}

  /** Text boxes in a detector input (shared/ocr detectorInput) of this size. */
  async detect(input: Float32Array, width: number, height: number): Promise<TextBox[]> {
    const s = this.sessions.detector
    const out = await s.run({ [s.inputNames[0]]: new this.ort.Tensor('float32', input, [1, 3, height, width]) })
    return findTextBoxes(out[s.outputNames[0]].data as Float32Array, width, height)
  }

  /** Reads lines (shared/ocr recognizerInput), one at a time: their widths differ. */
  async read(lines: { tensor: Float32Array; width: number }[]): Promise<ReadLine[]> {
    const s = this.sessions.recognizer
    const out: ReadLine[] = []
    for (const { tensor, width } of lines) {
      const r = (await s.run({ [s.inputNames[0]]: new this.ort.Tensor('float32', tensor, [1, 3, REC_HEIGHT, width]) }))[s.outputNames[0]]
      const [, steps, classes] = r.dims as number[]
      if (classes !== CHARS.length + 2) throw new Error('the text model does not match its characters')
      out.push(ctcDecode(r.data as Float32Array, steps, classes, CHARS))
    }
    return out
  }
}
