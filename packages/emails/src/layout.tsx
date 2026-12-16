import { Body, Container, Head, Heading, Html, Link, Text } from "react-email";

export type Content = { subject: string; body: string; link?: { label: string; url: string } };

export function Layout({ subject, body, link }: Content) {
  return (
    <Html lang="en">
      <Head />
      <Body
        style={{
          backgroundColor: "#f4f4f5",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          margin: 0,
          padding: "24px 0",
        }}
      >
        <Container
          style={{
            backgroundColor: "#ffffff",
            border: "1px solid #e4e4e7",
            borderRadius: 8,
            maxWidth: 640,
            padding: 24,
          }}
        >
          <Text style={{ color: "#71717a", fontSize: 13, margin: "0 0 8px" }}>limpet.sh</Text>
          <Heading style={{ color: "#18181b", fontSize: 22, lineHeight: "28px", margin: 0 }}>
            {subject}
          </Heading>
          <Text style={{ color: "#27272a" }}>{body}</Text>
          {link && (
            <Link style={{ color: "#2563eb", textDecoration: "underline" }} href={link.url}>
              {link.label}
            </Link>
          )}
        </Container>
      </Body>
    </Html>
  );
}
