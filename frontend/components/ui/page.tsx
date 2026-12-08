type PageProps = {
  children: React.ReactNode;
  className?: string;
};

/** The standard page container: width limit, padding and vertical rhythm. */
export function Page({ children, className = "" }: PageProps) {
  return (
    <div
      className={`mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 md:px-8 md:py-8 ${className}`}
    >
      {children}
    </div>
  );
}
