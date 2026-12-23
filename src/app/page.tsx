import { preload } from "react-dom";
import TransitApp from "@/components/TransitApp";

export default function Home() {
  // The region the app opens in. Asked for from the HTML, it does not wait for the JavaScript to arrive.
  preload("/data/amba/network.json", { as: "fetch", crossOrigin: "anonymous" });
  return <TransitApp />;
}
