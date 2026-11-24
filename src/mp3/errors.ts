/** Thrown when the input is not an MPEG-1 Layer III stream we can count. */
export class InvalidMp3Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMp3Error';
  }
}
