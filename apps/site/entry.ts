import { start } from "./main";
import { studio } from "../studio/product";
import { preview } from "./preview";

start({ studio: preview(studio) });
