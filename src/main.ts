import { start } from "./server";
const app = start(Number(process.env.PORT ?? 4210));
console.log("SMART Imaging running at " + app.url);
