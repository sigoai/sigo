import { MonitorIcon } from "lucide-react";
import { useState } from "react";

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationRoot,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

function EmptyGallery() {
  return (
    <GalleryState title="Icon, title, description, action">
      <GalleryBox wide>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MonitorIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No computers yet</EmptyTitle>
            <EmptyDescription>
              Run sigo login on a computer to link it to your account.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="primary">View steps</Button>
          </EmptyContent>
        </Empty>
      </GalleryBox>
    </GalleryState>
  );
}

function ItemGallery() {
  return (
    <>
      {(["default", "outline", "muted"] as const).map((variant) => (
        <GalleryState key={variant} title={`Variant ${variant}`}>
          <GalleryBox wide>
            <Item variant={variant}>
              <ItemMedia variant="icon">
                <MonitorIcon aria-hidden="true" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>MacBook Pro</ItemTitle>
                <ItemDescription>4 terminals · Online</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button variant="outline" size="small">
                  Open
                </Button>
              </ItemActions>
            </Item>
          </GalleryBox>
        </GalleryState>
      ))}
      <GalleryState title="Group, header/footer, small">
        <GalleryBox wide>
          <ItemGroup>
            <Item size="sm" variant="outline" role="listitem">
              <ItemHeader>Phone</ItemHeader>
              <ItemContent>
                <ItemTitle>iPhone</ItemTitle>
              </ItemContent>
              <ItemFooter>3 min ago</ItemFooter>
            </Item>
          </ItemGroup>
          <ItemSeparator />
          <ItemGroup>
            <Item size="sm" variant="outline" role="listitem">
              <ItemContent>
                <ItemTitle>iPad</ItemTitle>
              </ItemContent>
            </Item>
          </ItemGroup>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function PaginationGallery() {
  const [page, setPage] = useState(5);
  return (
    <>
      <GalleryState title="Composed">
        <Pagination total={12} current={page} onPageChange={setPage} />
      </GalleryState>
      <GalleryState title="Primitives">
        <PaginationRoot>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious href="#prev" />
            </PaginationItem>
            <PaginationItem>
              <PaginationLink href="#1">1</PaginationLink>
            </PaginationItem>
            <PaginationItem>
              <PaginationLink href="#2" isActive>
                2
              </PaginationLink>
            </PaginationItem>
            <PaginationItem>
              <PaginationEllipsis />
            </PaginationItem>
            <PaginationItem>
              <PaginationNext href="#next" />
            </PaginationItem>
          </PaginationContent>
        </PaginationRoot>
      </GalleryState>
    </>
  );
}

export const layoutCollectionEntries = {
  empty: {
    covers: [Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle],
    render: EmptyGallery,
  },
  item: {
    covers: [
      Item,
      ItemActions,
      ItemContent,
      ItemDescription,
      ItemFooter,
      ItemGroup,
      ItemHeader,
      ItemMedia,
      ItemSeparator,
      ItemTitle,
    ],
    render: ItemGallery,
  },
  pagination: {
    covers: [
      Pagination,
      PaginationContent,
      PaginationEllipsis,
      PaginationItem,
      PaginationLink,
      PaginationNext,
      PaginationPrevious,
      PaginationRoot,
    ],
    render: PaginationGallery,
  },
} satisfies GalleryGroup;
