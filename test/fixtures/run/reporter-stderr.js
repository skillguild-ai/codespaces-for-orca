// The same as reporter-stdout.js, with other words, for the error output.
export default async function* reporter(source) {
  for await (const event of source) {
    if (event.type === 'test:pass' || event.type === 'test:fail') yield `stderr ${event.type}: ${event.data.name}\n`;
  }
}
