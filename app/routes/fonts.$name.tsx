// The font, for the car owner's page.
import type { LoaderFunctionArgs } from "react-router";
import { fontFile } from "../fonts.server.mjs";

export const loader = ({ params }: LoaderFunctionArgs) => fontFile(params.name);
