import { WaysList } from "./ways-list";
import { waysModel, type WaysModel } from "./ways";

/** The ways of all data objects, one below the other. Takes the whole model and sends the browser only what the pictures need. */
export const DataWays = ({ model }: { model: WaysModel }) => <WaysList model={waysModel(model)} />;
