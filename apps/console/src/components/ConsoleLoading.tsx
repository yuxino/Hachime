export default function ConsoleLoading({ children }: { children: string }) {
  return (
    <main className="hachime-boot" role="status">
      <img src={import.meta.env.BASE_URL + 'avatar.png'} width={40} height={40} alt="" />
      <span>Hachime</span>
      <span className="sr-only">{children}</span>
    </main>
  );
}
