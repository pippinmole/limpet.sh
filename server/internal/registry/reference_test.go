package registry

import "testing"

func TestIsTrustedPublisher(t *testing.T) {
	for _, r := range []Ref{
		{Domain: "docker.io", Repository: "library/../evil"},
		{Domain: "docker.io", Repository: "libraryx/y"},
		{Domain: "evil.io", Repository: "library/x"},
		{Domain: "docker.io", Repository: "library/a/b"},
	} {
		if r.IsTrustedPublisher() {
			t.Errorf("trusted %+v", r)
		}
	}

	for _, name := range []string{"postgres", "docker.io/library/postgres", "registry-1.docker.io/library/postgres:17"} {
		r, err := ParseRepoDigest(name + "@" + testDigest)
		if err != nil || !r.IsTrustedPublisher() {
			t.Errorf("untrusted %s: %v", name, err)
		}
	}
}
