// What the page remembers between two redraws. No page here, so the tests run it under plain Node.

// ---------------------------------------------------------------- drafts

// What the person has typed and not sent, by conversation and box: two conversations can have an item with the same uid
export class Drafts {
  private readonly texts = new Map<string, string>()

  private key(session: string | undefined, box: string): string {
    return JSON.stringify([session ?? '', box])
  }
  get(session: string | undefined, box: string): string {
    return this.texts.get(this.key(session, box)) ?? ''
  }
  set(session: string | undefined, box: string, text: string): void {
    if (text === '') this.texts.delete(this.key(session, box))
    else this.texts.set(this.key(session, box), text)
  }
}
