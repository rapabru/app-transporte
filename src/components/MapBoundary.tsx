"use client";

import { Component, type ReactNode } from "react";
import MapUnavailable from "./MapUnavailable";

/** Keeps a map failure (its code did not load, the GPU refused the context) from taking down the whole page. */
export default class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <MapUnavailable reason="No se pudo mostrar el mapa" /> : this.props.children;
  }
}
