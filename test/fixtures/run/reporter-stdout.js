// A reporter for node --test whose output has no times in it, so that two runs can be compared whole.
export default async function* reporter(source) {
  for await (const event of source) {
    if (event.type === 'test:pass' || event.type === 'test:fail') yield `stdout ${event.type}: ${event.data.name}\n`;
  }
}
