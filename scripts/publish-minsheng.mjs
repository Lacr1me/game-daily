import { parsePublishArgs, publishChannel } from './publish-channel.mjs';
const options = parsePublishArgs(process.argv.slice(2));
const result = await publishChannel({ channel: 'minsheng', ...options });
console.log(JSON.stringify(result,null,2));
