import { text } from "node:stream/consumers";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FlowDiagram } from "../src/components/flows/flow-diagram";
import { WayDiagram } from "../src/components/flows/way-diagram";

/**
 * Turns the diagrams into HTML for `flow-diagrams.test.ts`. A process of its
 * own, because the tests run with the condition "react-server", in which React
 * cannot render to HTML.
 */
export type Diagrams = Record<string, { flow: ComponentProps<typeof FlowDiagram> } | { way: ComponentProps<typeof WayDiagram> }>;

const diagrams: Diagrams = JSON.parse(await text(process.stdin));
console.log(JSON.stringify(Object.fromEntries(Object.entries(diagrams).map(([name, props]) => [name, renderToStaticMarkup("flow" in props ? <FlowDiagram {...props.flow} /> : <WayDiagram {...props.way} />)]))));
