// Maps the Herdr runtime modules to test mocks: node --import ./tests/register.mjs --test tests/
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
