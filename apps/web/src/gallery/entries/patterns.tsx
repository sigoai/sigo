import { MonitorIcon, SearchIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";

import {
  Badge,
  Button,
  DataTable,
  DataTableSortButton,
  EmptyPage,
  EmptyState,
  FilterBar,
  FilterBarItem,
  Input,
  ListRow,
  ListRowGroup,
  PageHeader,
  Panel,
  SettingsChoiceCard,
  SettingsChoiceGroup,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  InitialTile,
  StatusDot,
  StatusLabel,
  Switch,
  type DataTableColumn,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_DEVICES, GALLERY_TERMINALS, type GalleryTerminal } from "../fixtures.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

const TERMINAL_COLUMNS: readonly DataTableColumn<GalleryTerminal>[] = [
  {
    id: "name",
    header: (
      <DataTableSortButton direction="asc" aria-label="Sort by name">
        Name
      </DataTableSortButton>
    ),
    cell: (terminal) => terminal.name,
  },
  {
    id: "space",
    header: "Space",
    cell: (terminal) => (
      <span className="flex items-center gap-1.5">
        <InitialTile name={terminal.space} />
        {terminal.space}
      </span>
    ),
  },
  {
    id: "status",
    header: "Status",
    cell: (terminal) => <StatusLabel status={terminal.status} />,
  },
  {
    id: "updated",
    header: (
      <DataTableSortButton direction={null} align="end" aria-label="Sort by updated time">
        Updated
      </DataTableSortButton>
    ),
    cell: (terminal) => terminal.updated,
    numeric: true,
  },
];

function DataTableGallery() {
  return (
    <>
      {(["default", "dense"] as const).map((density) => (
        <GalleryState key={density} title={`Table ${density}`}>
          <GalleryBox wide>
            <DataTable
              aria-label={`Terminals ${density}`}
              layout="table"
              density={density}
              columns={TERMINAL_COLUMNS}
              data={GALLERY_TERMINALS}
              getRowKey={(terminal) => terminal.id}
            />
          </GalleryBox>
        </GalleryState>
      ))}
      <GalleryState title="Card layout">
        <GalleryBox wide>
          <DataTable
            aria-label="Terminal cards"
            layout="card"
            cardColumns={2}
            columns={TERMINAL_COLUMNS}
            data={GALLERY_TERMINALS.slice(0, 2)}
            getRowKey={(terminal) => terminal.id}
          />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Empty data">
        <GalleryBox wide>
          <DataTable
            aria-label="Empty table"
            layout="table"
            columns={TERMINAL_COLUMNS}
            data={[]}
            getRowKey={(terminal) => terminal.id}
            emptyState="No terminals yet"
          />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function EmptyPageGallery() {
  return (
    <>
      {(["tasks", "folder", "page", "computer", "terminal", "power"] as const).map((art) => (
        <GalleryState key={art} title={`Picture: ${art}`}>
          <GalleryBox wide>
            <EmptyPage art={art} title="What needs to be done?" detail="Write it down once.">
              <Button variant="primary">New Task</Button>
            </EmptyPage>
          </GalleryBox>
        </GalleryState>
      ))}
      <GalleryState title="A page that could not load">
        <GalleryBox wide>
          <EmptyPage title="You are offline" detail="Try again when you are back." alert>
            <Button>Try again</Button>
          </EmptyPage>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function EmptyStateGallery() {
  return (
    <GalleryState title="Icon, copy, action">
      <GalleryBox wide>
        <EmptyState
          icon={<MonitorIcon aria-hidden="true" />}
          action={<Button variant="primary">Add computer</Button>}
        >
          No computers linked to this account yet.
        </EmptyState>
      </GalleryBox>
    </GalleryState>
  );
}

function FilterBarGallery() {
  const [value, setValue] = useState("all");
  return (
    <GalleryState title="Selected, unselected, disabled, trailing slot">
      <GalleryBox wide>
        <FilterBar
          aria-label="Filter computers"
          value={value}
          onValueChange={setValue}
          end={
            <Input
              size="sm"
              leftIcon={<SearchIcon aria-hidden="true" />}
              placeholder="Search"
              aria-label="Search computers"
            />
          }
        >
          <FilterBarItem value="all">All</FilterBarItem>
          <FilterBarItem value="online">Online</FilterBarItem>
          <FilterBarItem value="offline" disabled>
            Offline
          </FilterBarItem>
        </FilterBar>
      </GalleryBox>
    </GalleryState>
  );
}

function ListRowGallery() {
  return (
    <GalleryState title="Default, selected, link row">
      <GalleryBox wide>
        <ListRowGroup>
          {GALLERY_TERMINALS.slice(0, 2).map((terminal, index) => (
            <ListRow
              key={terminal.id}
              leading={<StatusDot status={terminal.status} />}
              title={terminal.name}
              description={terminal.space}
              trailing={<span className="text-fg-muted">{terminal.updated}</span>}
              selected={index === 1}
            />
          ))}
          <ListRow asChild title="Open settings" description="Link row">
            <a href="#settings">Open settings</a>
          </ListRow>
        </ListRowGroup>
      </GalleryBox>
    </GalleryState>
  );
}

function PageHeaderGallery() {
  return (
    <GalleryState title="Title, subtitle, action, toolbar">
      <GalleryBox wide>
        <PageHeader
          title="My computers"
          subtitle="3 devices"
          leading={<MonitorIcon aria-hidden="true" />}
          actions={<Button variant="primary">Add computer</Button>}
          toolbar={<Badge color="green">All online</Badge>}
        />
      </GalleryBox>
    </GalleryState>
  );
}

function PanelGallery() {
  return (
    <GalleryState title="With title and action, flush">
      <GalleryBox>
        <Panel title="Devices" actions={<Button size="small">Manage</Button>}>
          3 devices connected.
        </Panel>
      </GalleryBox>
      <GalleryBox>
        <Panel flush title="Terminals">
          <ListRowGroup>
            <ListRow title="claude · sigo" />
          </ListRowGroup>
        </Panel>
      </GalleryBox>
    </GalleryState>
  );
}

function SettingsGallery() {
  return (
    <>
      <GalleryState title="Section, rows, choice cards">
        <GalleryBox wide>
          <SettingsSample idPrefix="inset" />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Open list inside SettingsPage (Settings dialog, decision 0164)">
        <GalleryBox wide>
          <SettingsPage>
            <SettingsSample idPrefix="open" />
          </SettingsPage>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function SettingsSample({ idPrefix }: { idPrefix: string }) {
  return (
    <SettingsSection
      title="Appearance"
      description="Applies only to this device."
      actions={<Button size="small">Reset</Button>}
    >
      <SettingsChoiceGroup aria-label="Theme" defaultValue="dark">
        {(["system", "light", "dark"] as const).map((value) => (
          <SettingsChoiceCard
            key={value}
            value={value}
            preview={<div className="h-12 rounded-inner bg-fill-regular" />}
          >
            {value === "system" ? "System" : value === "light" ? "Light" : "Dark"}
          </SettingsChoiceCard>
        ))}
      </SettingsChoiceGroup>
      <SettingsGroup>
        <SettingsRow
          label="Notify when done"
          description="Push to your phone when a terminal needs you"
          htmlFor={`gallery-settings-notify-${idPrefix}`}
        >
          <Switch id={`gallery-settings-notify-${idPrefix}`} defaultChecked />
        </SettingsRow>
        {GALLERY_DEVICES.map((device) => (
          <SettingsRow
            key={device.id}
            label={device.name}
            description={device.kind}
            leading={
              device.kind === "Computer" ? (
                <MonitorIcon aria-hidden="true" />
              ) : (
                <SmartphoneIcon aria-hidden="true" />
              )
            }
          >
            {device.lastSeen}
          </SettingsRow>
        ))}
        <SettingsRow
          label="Color scheme"
          description="Stacked row for full-width controls inside a group."
          layout="stacked"
        >
          <SettingsChoiceGroup aria-label="Color scheme" defaultValue="sigo">
            {(["sigo", "paper"] as const).map((value) => (
              <SettingsChoiceCard
                key={value}
                value={value}
                preview={<div className="h-10 rounded-inner bg-fill-regular" />}
              >
                {value === "sigo" ? "Sigo" : "Paper"}
              </SettingsChoiceCard>
            ))}
          </SettingsChoiceGroup>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

export const patternEntries = {
  "data-table": { covers: [DataTable, DataTableSortButton], render: DataTableGallery },
  "empty-page": { covers: [EmptyPage], render: EmptyPageGallery },
  "empty-state": { covers: [EmptyState], render: EmptyStateGallery },
  "filter-bar": { covers: [FilterBar, FilterBarItem], render: FilterBarGallery },
  "list-row": { covers: [ListRow, ListRowGroup], render: ListRowGallery },
  "page-header": { covers: [PageHeader], render: PageHeaderGallery },
  panel: { covers: [Panel], render: PanelGallery },
  settings: {
    covers: [
      SettingsChoiceCard,
      SettingsChoiceGroup,
      SettingsGroup,
      SettingsPage,
      SettingsRow,
      SettingsSection,
    ],
    render: SettingsGallery,
  },
} satisfies GalleryGroup;
