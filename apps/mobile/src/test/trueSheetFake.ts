// Test double for TrueSheet (vitest alias `@lodev09/react-native-true-sheet` -> this file) plus `nativeSheetFake` controls.
// Simulates only the JS-visible contract: lazy body mount (header slot mounts before body),
// present()/dismiss() promises, will/did events, and position events. `autoSettle` defaults to true: present/dismiss complete on the next microtask.
// Note: this fake does not prove native input delivery or real dismiss animations, only public state-machine wiring.
import { Component, createElement, type ReactNode } from "react";

interface FakeProps {
  readonly children?: ReactNode;
  readonly header?: ReactNode;
  readonly footer?: ReactNode;
  readonly footerOptions?: { readonly position?: string; readonly avoidKeyboard?: boolean };
  readonly scrollableRef?: { readonly current: unknown };
  readonly testID?: string;
  readonly detents?: readonly unknown[];
  readonly onDidPresent?: (event: { nativeEvent: unknown }) => void;
  readonly onWillDismiss?: (event: { nativeEvent: unknown }) => void;
  readonly onDidDismiss?: (event: { nativeEvent: unknown }) => void;
  readonly onPositionChange?: (event: { nativeEvent: { position: number } }) => void;
}

interface Pending {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

export interface NativeSheetHandle {
  readonly testID: string | undefined;
  readonly detents: readonly unknown[] | undefined;
  readonly mounted: boolean;
  readonly presentCalls: number;
  readonly dismissCalls: number;
  readonly detentIndex: number;
  readonly completePresent: (position?: number) => void;
  readonly failPresent: (error: unknown) => void;
  readonly completeDismiss: () => void;
  readonly userDismiss: () => void;
  readonly emitPosition: (position: number) => void;
  readonly resolveDismissOnly: () => void;
  readonly emitDidDismiss: () => void;
}

const HALF_HEIGHT_POSITION = 400;
const mountedSheets = new Set<FakeTrueSheet>();

export const nativeSheetFake = {
  autoSettle: true,
  sheets(): NativeSheetHandle[] {
    return [...mountedSheets].map((sheet) => sheet.handle);
  },
  sheet(testID: string): NativeSheetHandle {
    const found = [...mountedSheets].find((sheet) => sheet.props.testID === testID);
    if (found === undefined) throw new Error(`Native sheet ${testID} is not mounted`);
    return found.handle;
  },
  reset(): void {
    nativeSheetFake.autoSettle = true;
  },
};

class FakeTrueSheet extends Component<FakeProps, { mounted: boolean }> {
  override state = { mounted: false };
  private presentCalls = 0;
  private dismissCalls = 0;
  private detentIndex = 0;
  private pendingPresent: Pending | null = null;
  private pendingDismiss: Pending | null = null;

  readonly handle: NativeSheetHandle = {
    get testID() {
      return undefined;
    },
    detents: undefined,
    mounted: false,
    presentCalls: 0,
    dismissCalls: 0,
    detentIndex: 0,
    completePresent: (position = HALF_HEIGHT_POSITION) => this.completePresent(position),
    failPresent: (error) => this.failPresent(error),
    completeDismiss: () => this.completeDismiss(),
    userDismiss: () => {
      this.props.onWillDismiss?.({ nativeEvent: null });
      this.completeDismiss();
    },
    emitPosition: (position) => this.props.onPositionChange?.({ nativeEvent: { position } }),
    resolveDismissOnly: () => {
      const pending = this.pendingDismiss;
      this.pendingDismiss = null;
      this.setState({ mounted: false });
      pending?.resolve();
    },
    emitDidDismiss: () => this.props.onDidDismiss?.({ nativeEvent: null }),
  };

  constructor(props: FakeProps) {
    super(props);
    Object.defineProperties(this.handle, {
      testID: { get: () => this.props.testID },
      detents: { get: () => this.props.detents },
      mounted: { get: () => this.state.mounted },
      presentCalls: { get: () => this.presentCalls },
      dismissCalls: { get: () => this.dismissCalls },
      detentIndex: { get: () => this.detentIndex },
    });
  }

  override componentDidMount(): void {
    mountedSheets.add(this);
  }

  override componentWillUnmount(): void {
    mountedSheets.delete(this);
  }

  present(): Promise<void> {
    this.presentCalls += 1;
    this.setState({ mounted: true });
    return new Promise((resolve, reject) => {
      this.pendingPresent = { resolve, reject };
      if (nativeSheetFake.autoSettle)
        queueMicrotask(() => this.completePresent(HALF_HEIGHT_POSITION));
    });
  }

  async resize(index: number): Promise<void> {
    this.detentIndex = index;
  }

  dismiss(): Promise<void> {
    this.dismissCalls += 1;
    if (!this.state.mounted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.pendingDismiss = { resolve, reject };
      if (nativeSheetFake.autoSettle) queueMicrotask(() => this.completeDismiss());
    });
  }

  private completePresent(position: number): void {
    const pending = this.pendingPresent;
    if (pending === null) return;
    this.pendingPresent = null;
    this.props.onPositionChange?.({ nativeEvent: { position } });
    this.props.onDidPresent?.({ nativeEvent: null });
    pending.resolve();
  }

  private failPresent(error: unknown): void {
    const pending = this.pendingPresent;
    if (pending === null) return;
    this.pendingPresent = null;
    this.setState({ mounted: false });
    pending.reject(error);
  }

  private completeDismiss(): void {
    if (!this.state.mounted) return;
    this.props.onDidDismiss?.({ nativeEvent: null });
    this.setState({ mounted: false });
    const pending = this.pendingDismiss;
    this.pendingDismiss = null;
    pending?.resolve();
  }

  override render(): ReactNode {
    return createElement(
      "TrueSheet",
      {
        testID: this.props.testID,
        detents: this.props.detents,
        scrollableRef: this.props.scrollableRef,
      },
      this.state.mounted ? this.props.header : null,
      this.state.mounted ? this.props.children : null,
      this.state.mounted && this.props.footer
        ? createElement("TrueSheetFooter", this.props.footerOptions, this.props.footer)
        : null,
    );
  }
}

export { FakeTrueSheet as TrueSheet };
