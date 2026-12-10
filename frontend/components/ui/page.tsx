type PageProps = {
  children: React.ReactNode;
  className?: string;
  /** A wider limit, for pages that hold a list with an action column. */
  wide?: boolean;
};

/** The standard page container: width limit, padding and vertical rhythm. */
export function Page({ children, className = "", wide = false }: PageProps) {
  return (
    <div
      className={`mx-auto flex w-full ${wide ? "max-w-[1100px]" : "max-w-5xl"} flex-col gap-6 px-4 py-6 md:px-8 md:py-8 ${className}`}
    >
      {children}
    </div>
  );
}
