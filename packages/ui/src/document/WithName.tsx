/** `template` with its `{name}` replaced by `name`, isolated so right-to-left text can't reorder what is around it. */
export function WithName({ template, name }: { template: string; name: string }) {
  const [before, after] = template.split('{name}');
  return (
    <>
      {before}
      <bdi>{name}</bdi>
      {after}
    </>
  );
}
